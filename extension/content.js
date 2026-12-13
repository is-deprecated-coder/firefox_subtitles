// 자막 패널과 자막 레이어.
// 규칙: <video>에서는 재생 시각·상태와 화면상 크기·위치만 읽는다.
// 영상 내용, 사이트의 자막, 네트워크는 건드리지 않고, 파일은 밖으로 보내지 않는다.
(function () {
  "use strict";
  const Parser = globalThis.SubtitleParser;

  const MAX_ON = 3; // 동시에 띄울 수 있는 수
  const DEFAULT_ON = 2;
  const COLORS = ["#ffffff", "#ffe066", "#8ce9ff"];
  const PLACE_Y = { top: 0.16, bottom: 0.91 }; // 자막 아랫변의 높이 (영상 높이에 대한 비율)

  const state = {
    video: null,
    files: [], // { name, bytes, encoding, usedEncoding, skipped }
    subs: [], // 자막 하나 = 파일 속 언어 하나. 목록 순서가 쌓는 순서다.
    selected: null,
    visible: true,
    pageKey: null,
  };
  let ui = null;
  let frame = 0;

  // ---------- 영상 찾기 ----------
  function allVideos(node, out = []) {
    for (const el of node.querySelectorAll("*")) {
      if (el.localName === "video") out.push(el);
      const shadow = el.openOrClosedShadowRoot || el.shadowRoot;
      if (shadow) allVideos(shadow, out);
    }
    return out;
  }

  function area(el) {
    const r = el.getBoundingClientRect();
    return r.width * r.height;
  }

  function findVideo() {
    const videos = allVideos(document).filter((v) => area(v) > 0);
    videos.sort((a, b) => area(b) - area(a));
    return videos[0] || null;
  }

  // 같은 프레임에서 다른 영상으로 넘어갔는지 알아보는 키 (YouTube의 &t= 같은 변화는 무시)
  function pageKey() {
    const v = new URLSearchParams(location.search).get("v");
    return location.pathname + (v ? "?v=" + v : "");
  }

  // ---------- 화면 ----------
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, "Apple SD Gothic Neo", sans-serif; }
    .layer { position: fixed; z-index: 2147483647; pointer-events: none; overflow: hidden; }
    .stack { position: absolute; left: 0; right: 0; display: flex; flex-direction: column;
      align-items: center; gap: 0.25em; font-size: var(--base); }
    .stack.top { top: 6%; }
    .stack.bottom { bottom: 9%; }
    .sub { pointer-events: auto; cursor: move; user-select: none; touch-action: none; text-align: center;
      width: max-content; max-width: 92%; padding: 0 0.3em; border-radius: 0.2em; }
    .sub.free { position: absolute; transform: translateX(-50%); }
    .line { line-height: 1.35; white-space: pre-wrap; }
    .outline { text-shadow: 0 0 3px #000, 0 0 3px #000, 1px 1px 2px #000; }
    .panel { position: fixed; z-index: 2147483647; top: 12px; right: 12px; width: 310px;
      max-height: calc(100vh - 24px); overflow-y: auto; background: #1f2030; color: #eee;
      border: 1px solid #555; border-radius: 10px; padding: 10px; font-size: 13px;
      box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .panel.drag { outline: 2px dashed #ffd166; }
    .row { display: flex; gap: 4px; align-items: center; margin-top: 8px; }
    .row > span.label { width: 48px; flex: none; color: #aaa; }
    button, select { font-size: 12px; color: #eee; background: #33354a; border: 1px solid #555;
      border-radius: 6px; padding: 4px 6px; cursor: pointer; }
    button:disabled { opacity: .35; cursor: default; }
    select { flex: 1; min-width: 0; }
    .head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; }
    .item { display: flex; gap: 4px; align-items: center; margin-top: 4px; }
    .item .name { flex: 1; min-width: 0; text-align: left; overflow: hidden; white-space: nowrap;
      text-overflow: ellipsis; background: transparent; }
    .item.selected .name { border-color: #ffd166; }
    .settings { margin-top: 10px; border-top: 1px solid #444; }
    .status { margin-top: 8px; color: #aaa; font-size: 12px; white-space: pre-line; word-break: break-all; }
    .value { min-width: 44px; text-align: center; font-variant-numeric: tabular-nums; }
    .grow { flex: 1; min-width: 0; }
    input[type=color] { width: 32px; height: 22px; padding: 0; border: 0; background: none; }
    [hidden] { display: none !important; }
  `;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children);
    return node;
  }

  function button(text, onClick, title = "") {
    return el("button", { type: "button", textContent: text, title, onclick: onClick });
  }

  function row(label, ...children) {
    return el("div", { className: "row" }, el("span", { className: "label", textContent: label }), ...children);
  }

  function buildUI() {
    const host = el("div");
    host.id = "my-subtitle-overlay";
    // popover는 화면의 최상단 층(top layer)에 뜬다. <video> 자체가 전체화면이어도 그 위에 그릴 수 있다.
    host.popover = "manual";
    host.style.cssText =
      "position:fixed;inset:0 auto auto 0;margin:0;border:0;padding:0;width:0;height:0;overflow:visible;background:transparent";
    const root = host.attachShadow({ mode: "closed" });

    const topStack = el("div", { className: "stack top" });
    const bottomStack = el("div", { className: "stack bottom" });
    const layer = el("div", { className: "layer" }, topStack, bottomStack);

    const input = el("input", { type: "file", accept: ".srt,.smi,.sami", multiple: true, hidden: true });
    input.onchange = () => {
      const files = [...input.files];
      input.value = "";
      openFiles(files);
    };

    const list = el("div", { className: "list" });

    // 선택한 자막의 설정
    const offset = el("span", { className: "value offset grow" });
    const place = el("select", { className: "place" });
    for (const [value, label] of [["bottom", "아래"], ["top", "위"], ["free", "직접 옮긴 위치"]]) {
      place.append(new Option(label, value));
    }
    place.onchange = () => edit((s) => (s.place = place.value));
    const size = el("span", { className: "value size" });
    const color = el("input", { type: "color", className: "color" });
    color.oninput = () => edit((s) => (s.color = color.value));
    const outline = el("input", { type: "checkbox", className: "outline-toggle" });
    outline.onchange = () => edit((s) => (s.outline = outline.checked));
    const bg = el("input", { type: "range", className: "bg grow", min: 0, max: 100, step: 10 });
    bg.oninput = () => edit((s) => (s.bg = bg.value / 100));
    const encoding = el("select", { className: "encoding" });
    for (const [value, label] of [
      ["auto", "자동"], ["utf-8", "UTF-8"], ["euc-kr", "한국어 (CP949)"], ["utf-16le", "UTF-16"],
      ["shift_jis", "일본어 (Shift_JIS)"], ["gb18030", "중국어 간체 (GB18030)"], ["big5", "중국어 번체 (Big5)"],
    ]) encoding.append(new Option(label, value));
    encoding.onchange = () => state.selected && reload(state.selected.file, encoding.value);

    const shift = (ms) => edit((s) => (s.offsetMs += ms));
    const resize = (d) => edit((s) => (s.size = Math.min(2.5, Math.max(0.5, +(s.size + d).toFixed(1)))));

    const settings = el(
      "div",
      { className: "settings" },
      row(
        "싱크",
        button("−0.5", () => shift(-500), "자막을 0.5초 당기기"),
        button("−0.1", () => shift(-100), "자막을 0.1초 당기기"),
        offset,
        button("+0.1", () => shift(100), "자막을 0.1초 늦추기"),
        button("+0.5", () => shift(500), "자막을 0.5초 늦추기"),
        button("0", () => edit((s) => (s.offsetMs = 0)), "싱크 초기화")
      ),
      row("위치", place, button("위치 초기화", () => edit((s) => (s.place = "bottom")))),
      row(
        "크기",
        button("−", () => resize(-0.1), "글자 작게"),
        size,
        button("+", () => resize(0.1), "글자 크게"),
        el("span", { className: "grow" }),
        color,
        el("label", {}, outline, " 외곽선")
      ),
      row("배경", bg),
      row("인코딩", encoding)
    );

    const visible = el("input", { type: "checkbox", className: "visible", checked: true });
    visible.onchange = () => (state.visible = visible.checked);
    const status = el("div", { className: "status message" });
    const clock = el("div", { className: "status clock" });

    const panel = el(
      "div",
      { className: "panel", hidden: true },
      el("div", { className: "head" }, "내 자막", button("✕", () => (panel.hidden = true), "패널 닫기 (자막은 유지)")),
      el("div", { className: "row" }, button("자막 파일 열기 (SRT·SMI)", () => input.click()), input),
      list,
      settings,
      el("div", { className: "row" }, el("label", {}, visible, " 자막 표시")),
      status,
      clock
    );

    // 패널에서 누른 키가 사이트 플레이어 단축키로 가지 않게 한다.
    for (const type of ["keydown", "keyup", "keypress", "click", "dblclick"]) {
      panel.addEventListener(type, (e) => e.stopPropagation());
    }

    root.append(el("style", { textContent: CSS }), layer, panel);
    ui = {
      host, layer, topStack, bottomStack, panel, list, settings,
      offset, place, size, color, outline, bg, encoding, status, clock,
    };
    raise();
    renderPanel();
  }

  // 최상단 층은 나중에 올라온 것이 위에 온다. 다시 띄워서 맨 위로 올린다.
  function raise() {
    if (!ui.host.isConnected) document.documentElement.append(ui.host);
    if (ui.host.matches(":popover-open")) ui.host.hidePopover();
    ui.host.showPopover();
  }
  document.addEventListener("fullscreenchange", () => ui && raise(), true);

  // ---------- 패널 ----------
  const countOn = () => state.subs.filter((s) => s.on).length;
  const say = (text) => (ui.status.textContent = text);

  function renderPanel() {
    ui.list.replaceChildren(
      ...state.subs.map((sub, i) => {
        const on = el("input", { type: "checkbox", checked: sub.on, title: "화면에 표시" });
        on.onchange = () => setOn(sub, on.checked);
        const label = `${sub.label} · ${sub.file.name}`;
        const name = button(label, () => {
          state.selected = sub;
          renderPanel();
        }, `${label} (${sub.cues.length}줄)`);
        name.className = "name";
        const up = button("▲", () => move(i, -1), "위로");
        const down = button("▼", () => move(i, 1), "아래로");
        up.disabled = i === 0;
        down.disabled = i === state.subs.length - 1;
        return el(
          "div",
          { className: "item" + (sub === state.selected ? " selected" : "") },
          on, name, up, down,
          button("✕", () => removeFile(sub.file), "이 파일 닫기")
        );
      })
    );
    const s = state.selected;
    ui.settings.hidden = !s;
    if (!s) return;
    const sec = s.offsetMs / 1000;
    ui.offset.textContent = (sec > 0 ? "+" : "") + sec.toFixed(1) + "초";
    ui.place.value = s.place;
    ui.size.textContent = Math.round(s.size * 100) + "%";
    ui.color.value = s.color || COLORS[0];
    ui.outline.checked = s.outline;
    ui.bg.value = Math.round(s.bg * 100);
    ui.encoding.value = s.file.encoding;
  }

  // 선택한 자막의 설정을 바꾸고 다시 그린다.
  function edit(change) {
    if (!state.selected) return;
    change(state.selected);
    renderPanel();
    relayout();
  }

  function setOn(sub, on) {
    if (on && countOn() >= MAX_ON) {
      say(`동시에 ${MAX_ON}개까지만 표시합니다. 다른 자막을 먼저 꺼 주세요.`);
    } else {
      turn(sub, on);
      if (on) state.selected = sub;
    }
    renderPanel();
    relayout();
  }

  function turn(sub, on) {
    if (on && !sub.color) {
      const used = state.subs.filter((s) => s.on).map((s) => s.color);
      sub.color = COLORS.find((c) => !used.includes(c)) || COLORS[0];
    }
    sub.on = on;
  }

  function move(index, step) {
    const [sub] = state.subs.splice(index, 1);
    state.subs.splice(index + step, 0, sub);
    renderPanel();
    relayout();
  }

  // ---------- 파일 ----------
  async function openFiles(files) {
    const messages = [];
    for (const f of files) {
      if (!/\.(srt|smi|sami)$/i.test(f.name)) messages.push(`${f.name}: SRT 또는 SMI 파일만 열 수 있습니다.`);
      else if (f.size > 10 * 1024 * 1024) messages.push(`${f.name}: 10MB가 넘는 파일은 열지 않습니다.`);
      else messages.push(addFile({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), encoding: "auto" }));
    }
    if (!state.video) messages.push("이 페이지에서 영상을 찾지 못했습니다.");
    say(messages.join("\n"));
  }

  function parseFile(file) {
    const { text, encoding } = Parser.decode(file.bytes, file.encoding);
    const { tracks, skipped } = Parser.parse(file.name, text);
    file.usedEncoding = encoding;
    file.skipped = skipped;
    return tracks;
  }

  function makeSub(file, track) {
    return {
      file, trackId: track.id, label: track.label, cues: track.cues, lookup: Parser.createLookup(track.cues),
      on: false, offsetMs: 0, place: "bottom", x: 0.5, y: PLACE_Y.bottom,
      size: 1, color: null, outline: true, bg: 0, node: null, shownKey: null,
    };
  }

  function describe(file, tracks) {
    const lines = [file.name, `인코딩: ${file.usedEncoding}`];
    if (file.skipped) lines.push(`읽지 못한 줄: ${file.skipped}`);
    if (!tracks.length) lines.push("자막을 찾지 못했습니다. 다른 인코딩의 파일인지 확인해 주세요.");
    return lines.join("\n");
  }

  function addFile(file) {
    removeFile(state.files.find((f) => f.name === file.name)); // 같은 이름은 새로 연 것으로 바꾼다.
    const tracks = parseFile(file);
    const subs = tracks.map((t) => makeSub(file, t));
    if (!subs.length) return describe(file, tracks);
    state.files.push(file);
    state.subs.push(...subs);
    state.pageKey = pageKey();

    // 언어별 자막을 켠다. "전체(원본)"는 같은 내용이라 켜지 않는다.
    // 파일의 첫 언어는 최대 개수까지, 나머지 언어는 기본 개수까지만 켠다.
    const languages = subs.filter((s) => s.trackId !== "all");
    languages.forEach((sub, i) => {
      if (countOn() < (i === 0 ? MAX_ON : DEFAULT_ON)) turn(sub, true);
    });
    state.selected = languages.find((s) => s.on) || languages[0];
    renderPanel();
    relayout();
    start();
    return describe(file, tracks);
  }

  // 인코딩을 바꿔 다시 읽는다. 자막별 설정은 유지한다.
  function reload(file, encoding) {
    file.encoding = encoding;
    const tracks = parseFile(file);
    if (!tracks.length) return say(describe(file, tracks));
    const old = state.subs.filter((s) => s.file === file);
    const fresh = tracks.map((t) => {
      const sub = makeSub(file, t);
      const before = old.find((s) => s.trackId === t.id);
      return before ? Object.assign(before, { label: sub.label, cues: sub.cues, lookup: sub.lookup }) : sub;
    });
    const wasOn = old.some((s) => s.on);
    const at = state.subs.indexOf(old[0]);
    state.subs = state.subs.filter((s) => s.file !== file);
    state.subs.splice(at, 0, ...fresh);
    // 인코딩이 바뀌면 언어 구성이 달라질 수 있다. 켜진 것이 없어지면 첫 언어를 켠다.
    if (wasOn && !fresh.some((s) => s.on) && countOn() < MAX_ON) {
      turn(fresh.find((s) => s.trackId !== "all") || fresh[0], true);
    }
    if (!state.subs.includes(state.selected)) state.selected = fresh.find((s) => s.on) || fresh[0];
    say(describe(file, tracks));
    renderPanel();
    relayout();
  }

  function removeFile(file) {
    if (!file) return;
    state.files = state.files.filter((f) => f !== file);
    state.subs = state.subs.filter((s) => s.file !== file);
    if (!state.subs.includes(state.selected)) state.selected = state.subs.find((s) => s.on) || state.subs[0] || null;
    renderPanel();
    relayout();
  }

  function unload(message) {
    state.files = [];
    state.subs = [];
    state.selected = null;
    renderPanel();
    relayout();
    say(message);
  }

  // ---------- 자막 배치 ----------
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  function makeNode(sub) {
    const node = el("div", { className: "sub", hidden: true });
    node.onpointerdown = (e) => startDrag(e, sub);
    // 자막을 잡고 끌 때 플레이어가 재생/정지되지 않게 한다.
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) {
      node.addEventListener(type, (e) => e.stopPropagation());
    }
    return node;
  }

  function relayout() {
    if (!ui) return;
    const top = [];
    const bottom = [];
    ui.layer.querySelectorAll(".sub.free").forEach((n) => n.remove());
    for (const sub of state.subs.filter((s) => s.on)) {
      const node = sub.node || (sub.node = makeNode(sub));
      node.className = "sub" + (sub.place === "free" ? " free" : "") + (sub.outline ? " outline" : "");
      node.style.cssText = "";
      node.style.color = sub.color;
      node.style.background = sub.bg ? `rgba(0, 0, 0, ${sub.bg})` : "transparent";
      node.style.fontSize = `calc(var(--base) * ${sub.size})`;
      sub.shownKey = null;
      if (sub.place === "free") {
        setPosition(sub);
        ui.layer.append(node);
      } else {
        (sub.place === "top" ? top : bottom).push(node);
      }
    }
    ui.topStack.replaceChildren(...top);
    ui.bottomStack.replaceChildren(...bottom);
  }

  function setPosition(sub) {
    sub.node.style.left = sub.x * 100 + "%";
    sub.node.style.bottom = (1 - sub.y) * 100 + "%";
  }

  // 지금 자리: 자막의 가운데(x)와 아랫변(y)을 영상 크기에 대한 비율로 나타낸다.
  function positionOf(sub) {
    const layer = ui.layer.getBoundingClientRect();
    const box = sub.node.getBoundingClientRect();
    if (box.height) {
      return { x: (box.left + box.width / 2 - layer.left) / layer.width, y: (box.bottom - layer.top) / layer.height };
    }
    // 지금 보이는 글이 없으면 저장된 위치나 기본 자리에서 시작한다.
    return sub.place === "free" ? { x: sub.x, y: sub.y } : { x: 0.5, y: PLACE_Y[sub.place] };
  }

  function moveSub(sub, x, y) {
    const layer = ui.layer.getBoundingClientRect();
    if (!layer.width || !layer.height) return;
    // 쌓인 자리에 있었다면 꺼내서 레이어에 직접 놓는다.
    if (sub.place !== "free") {
      sub.place = "free";
      sub.node.classList.add("free");
      ui.layer.append(sub.node);
    }
    const box = sub.node.getBoundingClientRect();
    const half = box.width / 2 / layer.width;
    sub.x = clamp(x, half, 1 - half);
    sub.y = clamp(y, box.height / layer.height, 1);
    setPosition(sub);
  }

  function startDrag(e, sub) {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = positionOf(sub);
    const { clientX, clientY } = e;
    let moved = false;
    const onMove = (ev) => {
      const layer = ui.layer.getBoundingClientRect();
      const dx = ev.clientX - clientX;
      const dy = ev.clientY - clientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      moveSub(sub, from.x + dx / layer.width, from.y + dy / layer.height);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      state.selected = sub;
      renderPanel();
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  }

  // Alt+Shift+방향키: 선택한 자막을 영상 크기의 1%씩 옮긴다.
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  window.addEventListener("keydown", (e) => {
    const sub = state.selected;
    if (!e.altKey || !e.shiftKey || !ARROWS[e.key] || !sub?.on || ui.layer.hidden) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const [dx, dy] = ARROWS[e.key];
    const from = sub.place === "free" ? { x: sub.x, y: sub.y } : positionOf(sub);
    moveSub(sub, from.x + dx * 0.01, from.y + dy * 0.01);
    renderPanel();
  }, true);

  // ---------- 지금 상태 ----------
  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return [s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");
  }

  // 자막이 안 보일 때 이유를 알 수 있게, 영상 시각과 선택한 자막의 다음 시각(영상 기준)을 보여준다.
  function updateClock(video) {
    const sub = state.selected;
    let text = "";
    if (video && sub) {
      const now = video.currentTime * 1000;
      const next = sub.cues.find((c) => c.start + sub.offsetMs > now);
      text = `영상 ${formatTime(now)} · ` + (next ? `다음 자막 ${formatTime(next.start + sub.offsetMs)}` : "남은 자막 없음");
      // 긴 영상에 줄 수가 아주 적으면 대개 외국어 대사만 담은 자막이다.
      if (video.duration > 1800 && sub.cues.length < video.duration / 30) {
        text += `\n선택한 자막이 ${sub.cues.length}줄뿐입니다. 일부 장면만 담은 자막일 수 있습니다.`;
      }
    }
    if (ui.clock.textContent !== text) ui.clock.textContent = text;
  }

  // ---------- 그리기 ----------
  function fill(sub, cues) {
    const key = cues.map((c) => c.start + ":" + c.end).join("|");
    if (key === sub.shownKey) return;
    sub.shownKey = key;
    const rows = [];
    for (const cue of cues) {
      for (const line of cue.lines) {
        const div = el("div", { className: "line" });
        for (const run of line) {
          const span = el("span", { textContent: run.text });
          if (run.i) span.style.fontStyle = "italic";
          if (run.b) span.style.fontWeight = "bold";
          if (run.u) span.style.textDecoration = "underline";
          if (run.color) span.style.color = run.color;
          div.append(span);
        }
        rows.push(div);
      }
    }
    sub.node.replaceChildren(...rows);
    sub.node.hidden = !rows.length;
  }

  function tick() {
    frame = requestAnimationFrame(tick);
    if (state.subs.length && state.pageKey !== pageKey()) {
      unload("영상이 바뀌어 자막을 내렸습니다.");
    }
    if (!state.video?.isConnected || area(state.video) === 0) state.video = findVideo();

    // 페이지가 레이어를 지웠거나 닫았으면 다시 띄운다.
    if (!ui.host.isConnected || !ui.host.matches(":popover-open")) raise();

    const video = state.video;
    if (!ui.panel.hidden) updateClock(video);
    // YouTube 광고 중에는 currentTime이 광고의 시각이므로 숨긴다.
    ui.layer.hidden = !video || !state.visible || !!video.closest(".ad-showing");
    if (ui.layer.hidden) return;

    const r = video.getBoundingClientRect();
    Object.assign(ui.layer.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    ui.layer.style.setProperty("--base", Math.min(48, Math.max(14, r.height * 0.048)) + "px");
    const now = video.currentTime * 1000;
    for (const sub of state.subs) if (sub.on) fill(sub, sub.lookup(now - sub.offsetMs));
  }

  function start() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  // ---------- 끌어다 놓기: 패널을 한 번 연 뒤에만, 파일일 때만 ----------
  function isFileDrag(e) {
    return ui && !ui.panel.hidden && e.dataTransfer?.types.includes("Files");
  }
  window.addEventListener("dragover", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    ui.panel.classList.add("drag");
  }, true);
  window.addEventListener("dragleave", () => ui?.panel.classList.remove("drag"), true);
  window.addEventListener("drop", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    ui.panel.classList.remove("drag");
    openFiles([...e.dataTransfer.files]);
  }, true);

  // ---------- 툴바 버튼 ----------
  browser.runtime.onMessage.addListener((msg) => {
    if (msg.type === "probe") {
      const video = findVideo();
      // 이미 쓰고 있는 프레임이 우선이다.
      if (ui) browser.runtime.sendMessage({ type: "video-here", area: Number.MAX_SAFE_INTEGER });
      else if (video) browser.runtime.sendMessage({ type: "video-here", area: area(video) });
    } else if (msg.type === "toggle") {
      if (!ui) buildUI();
      ui.panel.hidden = !ui.panel.hidden;
      state.video = findVideo();
      if (!ui.panel.hidden && !state.video) say("이 페이지에서 영상을 찾지 못했습니다.");
      start();
    }
  });
})();
