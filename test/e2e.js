// 실제 Firefox(headless, 임시 프로필)에 확장을 올려 확인한다. 내려받는 것 없이 WebDriver BiDi를 쓴다.
// 실행: node test/e2e.js
// 시험용 복사본에서만 (1) 툴바 버튼 대신 페이지 로드 때 패널을 열고 (2) Shadow DOM을 연다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert");
const { spawn } = require("node:child_process");

const FIREFOX = process.env.FIREFOX || "/Applications/Firefox.app/Contents/MacOS/firefox";
const BIDI_PORT = 9337;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "subtitle-e2e-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 준비물 ----------
function silentWav(seconds) {
  const rate = 8000;
  const b = Buffer.alloc(44 + rate * seconds, 128);
  b.write("RIFF", 0); b.writeUInt32LE(36 + rate * seconds, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write("data", 36); b.writeUInt32LE(rate * seconds, 40);
  return b;
}
const wav = silentWav(30);

// CP949 바이트: "한글똠" (똠은 EUC-KR에 없는 CP949 확장 글자)
const korean = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x8c, 0x63]);
const smiFile = path.join(work, "sample.smi");
fs.writeFileSync(smiFile, Buffer.concat([
  Buffer.from("<SAMI><BODY>\r\n<SYNC Start=1000><P Class=KRCC>"), korean,
  Buffer.from("\r\n<SYNC Start=1000><P Class=ENCC><i>Hello</i><br>world\r\n<SYNC Start=20000><P Class=KRCC>&nbsp;\r\n<SYNC Start=20000><P Class=ENCC>&nbsp;\r\n</BODY></SAMI>"),
]));

const srtFile = path.join(work, "dual.srt");
fs.writeFileSync(srtFile, "1\n00:00:01,000 --> 00:00:09,000\n안녕\nHello to you\n\n2\n00:00:10,000 --> 00:00:12,000\n가자\nWe have to go\n");

const jaFile = path.join(work, "ja.srt");
fs.writeFileSync(jaFile, "1\n00:00:01,000 --> 00:00:09,000\nこんにちは\n");

function extensionCopy() {
  const dir = path.join(work, "ext");
  fs.cpSync(path.join(__dirname, "..", "extension"), dir, { recursive: true });
  const content = path.join(dir, "content.js");
  fs.writeFileSync(content, fs.readFileSync(content, "utf8").replace('mode: "closed"', 'mode: "open"'));
  fs.appendFileSync(path.join(dir, "background.js"), `
    browser.tabs.onUpdated.addListener((id, info, tab) => {
      if (info.status === "complete" && tab.url.includes("autotoggle")) setTimeout(() => togglePanel(tab), 500);
    });`);
  return dir;
}

function page(body) {
  return `<!doctype html><meta charset="utf-8"><body style="margin:20px;background:#456">${body}</body>`;
}
const video = '<div id="box" style="width:640px"><video src="/a.wav" preload="auto" style="width:640px;height:360px;background:#000"></video></div>';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/a.wav") {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
    const from = range ? +range[1] : 0;
    const to = range && range[2] ? +range[2] : wav.length - 1;
    res.writeHead(range ? 206 : 200, {
      "content-type": "audio/wav", "accept-ranges": "bytes", "content-length": to - from + 1,
      ...(range && { "content-range": `bytes ${from}-${to}/${wav.length}` }),
    });
    return res.end(wav.subarray(from, to + 1));
  }
  const headers = { "content-type": "text/html; charset=utf-8" };
  if (url.pathname === "/csp") headers["content-security-policy"] = "default-src 'self'; style-src 'none'; script-src 'none'";
  res.writeHead(200, headers);
  if (url.pathname === "/frame") {
    return res.end(page(`<iframe style="width:700px;height:440px" src="http://127.0.0.1:${server.address().port}/"></iframe>`));
  }
  res.end(page(video));
});

// ---------- BiDi ----------
let ws;
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
}
async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      await new Promise((resolve, reject) => {
        ws = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`);
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.type === "error") p.reject(new Error(`${p.method}: ${m.error} ${m.message}`));
        else p.resolve(m.result);
      };
      return;
    } catch {
      await sleep(200);
    }
  }
  throw new Error("Firefox에 연결하지 못했습니다.");
}

async function evaluate(context, expression) {
  const r = await send("script.evaluate", { expression, target: { context }, awaitPromise: true });
  if (r.type === "exception") throw new Error(r.exceptionDetails.text + " in " + expression);
  return r.result;
}
const value = async (context, expression) => (await evaluate(context, expression)).value;
async function until(context, expression, what) {
  for (let i = 0; i < 60; i++) {
    if (await value(context, expression)) return;
    await sleep(100);
  }
  throw new Error("시간 초과: " + what);
}

const root = "document.querySelector('#my-subtitle-overlay')?.shadowRoot";
// 화면에 보이는 자막 덩어리를 위에서 아래 순서로
const blocks = `[...${root}.querySelectorAll('.sub')].filter(n => !n.hidden && n.offsetParent !== null || n.matches('.free:not([hidden])')).sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y)`;
const shownText = `${blocks}.map(n => [...n.querySelectorAll('.line')].map(l => l.textContent).join('/')).join(' | ')`;
const click = (label) => `[...${root}.querySelectorAll('button')].find(b => b.textContent === '${label}').click()`;
const items = `[...${root}.querySelectorAll('.item')].map(i => (i.querySelector('input').checked ? '*' : '') + i.querySelector('.name').textContent).join(', ')`;
const select = (start) => `[...${root}.querySelectorAll('.item .name')].find(b => b.textContent.startsWith('${start}')).click()`;
const toggle = (start) => `[...${root}.querySelectorAll('.item')].find(i => i.querySelector('.name').textContent.startsWith('${start}')).querySelector('input').click()`;
const change = (selector, val, type = "change") => `(() => { const c = ${root}.querySelector('${selector}'); c.value = '${val}'; c.dispatchEvent(new Event('${type}')); })()`;
// n번째(위에서부터) 자막 덩어리의 위치와 모양
const box = (n) => `(() => { const b = ${blocks}[${n}], r = b.getBoundingClientRect(), v = document.querySelector('video').getBoundingClientRect(), c = getComputedStyle(b); return JSON.stringify({ x: r.x - v.x, y: r.y - v.y, w: r.width, h: r.height, vw: v.width, vh: v.height, color: c.color, font: parseFloat(c.fontSize), bg: c.backgroundColor }); })()`;

async function setFiles(context, files) {
  const input = await evaluate(context, `${root}.querySelector('input[type=file]')`);
  await send("input.setFiles", { context, element: { sharedId: input.sharedId }, files });
  const last = path.basename(files.at(-1));
  await until(context, `${root}.querySelector('.message').textContent.includes('${last}')`, "파일 읽기");
}
async function openSample(context) {
  await until(context, `!!${root} && !${root}.querySelector('.panel').hidden`, "패널 열림");
  await setFiles(context, [smiFile]);
}
async function seek(context, t) {
  await evaluate(context, `new Promise(r => { const v = document.querySelector('video'); v.onseeked = () => r(); v.currentTime = ${t}; })`);
  await sleep(150);
}

function check(name, actual, expected) {
  assert.deepStrictEqual(actual, expected, name);
  console.log("✔ " + name);
}

async function run(base, context) {
  const go = (url) => send("browsingContext.navigate", { context, url, wait: "complete" });
  const text = async () => { await sleep(120); return value(context, shownText); };
  const at = async (n) => JSON.parse(await value(context, box(n)));

  await go(base + "/?autotoggle");
  // 아래 검사는 한국어 문구를 기준으로 한다. 시험용 Firefox의 언어와 상관없게 패널에서 고른다.
  await until(context, `!!${root}`, "패널 생성");
  await evaluate(context, change(".language", "ko"));
  await openSample(context);
  check("SMI 언어별 분리, 둘 다 켜짐", await value(context, items), "*한국어 · sample.smi, *English · sample.smi");

  await seek(context, 0.6);
  check("영상 시각과 다음 자막 시각 안내", await value(context, `${root}.querySelector('.clock').textContent`), "영상 00:00:00 · 다음 자막 00:00:01");

  await seek(context, 1.5);
  check("두 언어 동시 표시 (CP949 자동 판별)", await text(), "한글똠 | Hello/world");
  const first = await at(0), second = await at(1);
  check("자막끼리 겹치지 않음", first.y + first.h <= second.y + 0.5, true);
  check("기본 색이 서로 다름", [first.color, second.color], ["rgb(255, 255, 255)", "rgb(255, 224, 102)"]);
  const aligned = await value(context, `(() => { const a = document.querySelector('video').getBoundingClientRect(), b = ${root}.querySelector('.layer').getBoundingClientRect(); return [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].every(d => Math.abs(d) < 1); })()`);
  check("자막 레이어가 영상 위치·크기와 일치", aligned, true);

  // 자막별 싱크
  await evaluate(context, `${select("한국어")}; ${click("+0.5")}; ${click("+0.5")}`);
  check("한 자막만 늦추면 다른 자막은 그대로", await text(), "Hello/world");
  await seek(context, 2.2);
  check("늦춘 자막은 2.2초에 보임", await text(), "한글똠 | Hello/world");
  await evaluate(context, click("0"));
  await seek(context, 1.5);

  // 위/아래 배치와 순서
  await evaluate(context, `${select("English")}; ${change(".place", "top")}`);
  check("한 자막을 위로 보내기", await text(), "Hello/world | 한글똠");
  const top = await at(0);
  check("위 자막은 화면 위쪽에 있음", top.y < top.vh * 0.25, true);
  await evaluate(context, click("위치 초기화"));
  check("위치 초기화", await text(), "한글똠 | Hello/world");
  await evaluate(context, `[...${root}.querySelectorAll('.item')][1].querySelector('button[title="위로"]').click()`);
  check("순서 바꾸기", await text(), "Hello/world | 한글똠");
  await evaluate(context, `[...${root}.querySelectorAll('.item')][0].querySelector('button[title="아래로"]').click()`);

  // 모양
  await evaluate(context, `${select("한국어")}; ${change(".color", "#ff0000", "input")}; ${change(".bg", "50", "input")}; ${click("+")}; ${click("+")}`);
  await sleep(150);
  const styled = await at(0);
  check("색·배경·크기 적용", [styled.color, styled.bg, Math.round((styled.font / first.font) * 10) / 10], ["rgb(255, 0, 0)", "rgba(0, 0, 0, 0.5)", 1.2]);

  // 끌어서 옮기기. 플레이어가 클릭을 받으면 안 된다.
  await evaluate(context, "window.playerClicks = 0; for (const t of ['click', 'mousedown', 'pointerdown']) document.querySelector('#box').addEventListener(t, () => playerClicks++); document.addEventListener('click', () => playerClicks++)");
  const before = await at(0);
  const vx = await value(context, "document.querySelector('video').getBoundingClientRect().x");
  const vy = await value(context, "document.querySelector('video').getBoundingClientRect().y");
  const cx = Math.round(vx + before.x + before.w / 2), cy = Math.round(vy + before.y + before.h / 2);
  await send("input.performActions", { context, actions: [{ type: "pointer", id: "mouse", actions: [
    { type: "pointerMove", x: cx, y: cy }, { type: "pointerDown", button: 0 },
    { type: "pointerMove", x: cx - 60, y: cy - 40 }, { type: "pointerMove", x: cx - 100, y: cy - 100 },
    { type: "pointerUp", button: 0 },
  ] }] });
  await sleep(150);
  const dragged = await value(context, `(() => { const b = ${blocks}.find(n => n.classList.contains('free')); const r = b.getBoundingClientRect(); return JSON.stringify([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]); })()`);
  check("끌어서 옮기기", JSON.parse(dragged).map((v, i) => Math.abs(v - [cx - 100, cy - 100][i]) <= 2), [true, true]);
  check("끌 때 플레이어는 클릭을 받지 않음", await value(context, "playerClicks"), 0);
  check("패널의 위치 표시", await value(context, `${root}.querySelector('.place').value`), "free");

  // 키보드로 옮기기 (Alt+Shift+↑)
  const yOfFree = `${blocks}.find(n => n.classList.contains('free')).getBoundingClientRect().bottom`;
  const y0 = await value(context, yOfFree);
  await send("input.performActions", { context, actions: [{ type: "key", id: "kb", actions: [
    { type: "keyDown", value: "\uE00A" }, { type: "keyDown", value: "\uE008" }, { type: "keyDown", value: "\uE013" },
    { type: "keyUp", value: "\uE013" }, { type: "keyUp", value: "\uE008" }, { type: "keyUp", value: "\uE00A" },
  ] }] });
  await sleep(150);
  check("Alt+Shift+↑ 로 1% 올리기", Math.round(y0 - (await value(context, yOfFree))), 4);

  // 영상 크기가 바뀌어도 비율 위치 유지
  const ratio = `(() => { const r = ${blocks}.find(n => n.classList.contains('free')).getBoundingClientRect(), v = document.querySelector('video').getBoundingClientRect(); return JSON.stringify([(r.x + r.width / 2 - v.x) / v.width, (r.bottom - v.y) / v.height]); })()`;
  const r1 = JSON.parse(await value(context, ratio));
  await evaluate(context, "(() => { const v = document.querySelector('video'); v.style.width = '960px'; v.style.height = '540px'; })()");
  await sleep(200);
  const r2 = JSON.parse(await value(context, ratio));
  check("영상 크기가 바뀌어도 비율 위치 유지", r1.map((v, i) => Math.abs(v - r2[i]) < 0.01), [true, true]);
  await evaluate(context, "(() => { const v = document.querySelector('video'); v.style.width = '640px'; v.style.height = '360px'; })()");
  await evaluate(context, click("위치 초기화"));

  // 여러 파일, 최대 3개
  await setFiles(context, [srtFile, jaFile]);
  check("파일 여러 개를 더해도 3개까지만 켜짐", await value(context, items),
    "*한국어 · sample.smi, *English · sample.smi, 전체 (원본 그대로) · dual.srt, *한국어 · dual.srt, English · dual.srt, 日本語 · ja.srt");
  await seek(context, 1.5);
  check("세 자막 동시 표시", await text(), "한글똠 | Hello/world | 안녕");
  await evaluate(context, toggle("日本語"));
  check("네 번째는 거절", await value(context, `${root}.querySelector('.message').textContent`), "동시에 3개까지만 표시합니다. 다른 자막을 먼저 꺼 주세요.");
  await evaluate(context, `${toggle("English · sample.smi")}; ${toggle("日本語")}`);
  check("하나를 끄면 다른 것을 켤 수 있음", await text(), "한글똠 | 안녕 | こんにちは");

  await evaluate(context, "(() => { const v = document.querySelector('video'); v.playbackRate = 2; v.currentTime = 0.6; return v.play(); })()");
  await until(context, `${shownText} === '한글똠 | 안녕 | こんにちは'`, "2배속 재생 중 자막 등장");
  console.log("✔ 2배속 재생을 따라감");
  await evaluate(context, "document.querySelector('video').pause()");
  await seek(context, 1.5);

  check("패널 밖으로 삐져나온 조작 요소 없음", await value(context, `(() => { const p = ${root}.querySelector('.panel').getBoundingClientRect(); return [...${root}.querySelectorAll('.panel button, .panel select, .panel input, .panel .value')].every(e => e.getBoundingClientRect().right <= p.right - 5); })()`), true);
  const shot = await send("browsingContext.captureScreenshot", { context });
  fs.writeFileSync(path.join(os.tmpdir(), "subtitle-e2e.png"), Buffer.from(shot.data, "base64"));

  // 언어 바꾸기: 이미 화면에 있는 문구까지 바뀌고, 자막과 설정은 그대로다.
  const panelText = `${root}.querySelector('.panel').innerText + [...${root}.querySelectorAll('.panel [title]')].map(n => n.title).join(' ')`;
  const hangul = `(${panelText}).replace(/한국어( \\(CP949\\))?|[^\\s·]*\\.(smi|srt)/g, '').match(/[가-힣]+/g)`;
  await evaluate(context, change(".language", "en"));
  await sleep(150);
  check("영어로 바꾸면 한글 문구가 남지 않음", await value(context, `String(${hangul})`), "null");
  check("영어 목록 이름", await value(context, items),
    "*한국어 · sample.smi, English · sample.smi, All (as in file) · dual.srt, *한국어 · dual.srt, English · dual.srt, *日本語 · ja.srt");
  check("영어 시각 안내", await value(context, `${root}.querySelector('.clock').textContent`), "Video 00:00:01 · No more subtitles");
  check("언어를 바꿔도 자막은 그대로", await text(), "한글똠 | 안녕 | こんにちは");
  check("영어 화면에서도 패널 밖으로 삐져나온 요소 없음", await value(context, `(() => { const p = ${root}.querySelector('.panel').getBoundingClientRect(); return [...${root}.querySelectorAll('.panel button, .panel select, .panel input, .panel .value, .panel .label')].every(e => e.getBoundingClientRect().right <= p.right - 5 && (!e.classList.contains('label') || e.scrollWidth <= e.clientWidth)); })()`), true);
  await evaluate(context, toggle("English · sample.smi"));
  check("영어 안내 메시지", await value(context, `${root}.querySelector('.message').textContent`), "Only 3 subtitles can be shown at once. Turn one off first.");
  const english = await send("browsingContext.captureScreenshot", { context });
  fs.writeFileSync(path.join(os.tmpdir(), "subtitle-en.png"), Buffer.from(english.data, "base64"));
  await evaluate(context, change(".language", "ko"));
  check("한국어로 되돌리면 안내 메시지도 바뀜", await value(context, `${root}.querySelector('.message').textContent`), "동시에 3개까지만 표시합니다. 다른 자막을 먼저 꺼 주세요.");

  // 파일 닫기
  await evaluate(context, `[...${root}.querySelectorAll('.item')].find(i => i.textContent.includes('dual.srt')).querySelector('button[title="이 파일 닫기"]').click()`);
  check("파일 닫기", await text(), "한글똠 | こんにちは");

  // 인코딩을 바꿔도 자막별 설정 유지
  await evaluate(context, `${select("한국어")}; ${change(".encoding", "euc-kr")}`);
  await sleep(150);
  check("인코딩을 다시 골라도 색 유지", (await at(0)).color, "rgb(255, 0, 0)");

  // 전체화면: headless Firefox는 전체화면 요청을 거부한다. 전체화면과 같은 층(top layer)에
  // <video>를 올려 "<video> 자체가 전체화면"인 겹침 상황을 만든다.
  await seek(context, 1.5);
  // 자막 한 줄의 가운데에서 맨 위에 있는 것
  const topmost = `(() => { const line = ${root}.querySelector('.line'); line.style.pointerEvents = 'auto'; const r = line.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); line.style.pointerEvents = ''; return hit.id || hit.localName; })()`;
  await evaluate(context, "(() => { const v = document.querySelector('video'); v.popover = 'manual'; v.style.cssText = 'position:fixed;inset:0;margin:0;border:0;padding:0;width:100vw;height:100vh;background:#000'; v.showPopover(); document.dispatchEvent(new Event('fullscreenchange')); })()");
  await sleep(300);
  check("<video>가 최상단 층을 덮어도 자막이 위에 보임", await value(context, topmost), "my-subtitle-overlay");
  check("커진 영상에 자막 영역을 맞춤", await value(context, `Math.abs(${root}.querySelector('.layer').getBoundingClientRect().width - innerWidth) < 1`), true);
  const full = await send("browsingContext.captureScreenshot", { context });
  fs.writeFileSync(path.join(os.tmpdir(), "subtitle-full.png"), Buffer.from(full.data, "base64"));
  await evaluate(context, "(() => { const v = document.querySelector('video'); v.hidePopover(); v.removeAttribute('popover'); v.style.cssText = 'width:640px;height:360px;background:#000'; })()");

  // 페이지 이동 없이 다른 영상으로 (YouTube 방식)
  await evaluate(context, "history.pushState(null, '', '/watch?v=next')");
  await sleep(200);
  check("다른 영상으로 바뀌면 자막을 내림", await value(context, shownText), "");
  check("자막 목록도 비움", await value(context, items), "");

  await go(base + "/csp?autotoggle");
  await openSample(context);
  await seek(context, 1.5);
  check("CSP가 엄격한 페이지에서도 스타일 적용", await value(context, `getComputedStyle(${root}.querySelector('.line')).color + ' ' + getComputedStyle(${root}.querySelector('.layer')).position`), "rgb(255, 255, 255) fixed");

  await go(base + "/frame?autotoggle");
  await sleep(1500);
  const tree = await send("browsingContext.getTree", { root: context });
  const child = tree.contexts[0].children[0].context;
  await openSample(child);
  await seek(child, 1.5);
  check("다른 도메인 iframe 안의 영상", await value(child, shownText), "한글똠 | Hello/world");
  check("바깥 페이지에는 패널을 만들지 않음", await value(context, "!document.querySelector('#my-subtitle-overlay')"), true);

  // 고른 언어는 다음에 연 페이지에도 남는다.
  await go(base + "/?autotoggle");
  await until(context, `!!${root}`, "패널 생성");
  await evaluate(context, change(".language", "en"));
  await sleep(300);
  await go(base + "/?autotoggle&again");
  await until(context, `${root}?.querySelector('.language').value === 'en'`, "언어 기억");
  check("새 페이지에서도 고른 언어 유지", await value(context, `${root}.querySelector('.head span').textContent`), "My subtitles");
}

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const profile = path.join(work, "profile");
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, "user.js"), 'user_pref("media.autoplay.default", 0);\n');
  const firefox = spawn(FIREFOX, ["--headless", "-no-remote", "-profile", profile, `--remote-debugging-port=${BIDI_PORT}`], { stdio: "ignore" });
  try {
    await connect();
    await send("session.new", { capabilities: {} });
    await send("webExtension.install", { extensionData: { type: "path", path: extensionCopy() } });
    const { contexts } = await send("browsingContext.getTree");
    await run(`http://localhost:${server.address().port}`, contexts[0].context);
    console.log("모두 통과");
  } finally {
    ws?.close();
    firefox.kill();
    server.close();
    server.closeAllConnections();
    await sleep(1000);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error("✖ " + e.message);
  process.exitCode = 1;
});
