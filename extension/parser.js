// SRT / SMI 파서. 내가 고른 자막 파일의 바이트만 다룬다.
(function (root) {
  "use strict";

  const LAST_CUE_MS = 4000;
  const CLASS_NAMES = { KRCC: "한국어", ENCC: "English", JPCC: "日本語", CNCC: "中文" };

  function decode(bytes, encoding = "auto") {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let enc = encoding;
    if (enc === "auto") {
      if (data[0] === 0xff && data[1] === 0xfe) enc = "utf-16le";
      else if (data[0] === 0xfe && data[1] === 0xff) enc = "utf-16be";
      else {
        try {
          return { text: new TextDecoder("utf-8", { fatal: true }).decode(data), encoding: "utf-8" };
        } catch {
          enc = "euc-kr"; // 브라우저의 euc-kr 디코더는 CP949를 포함한다.
        }
      }
    }
    return { text: new TextDecoder(enc).decode(data), encoding: enc };
  }

  function decodeEntities(s) {
    const named = { nbsp: " ", lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    return s.replace(/&(#x[0-9a-f]+|#\d+|nbsp|lt|gt|amp|quot|apos);?/gi, (all, e) => {
      if (e[0] !== "#") return named[e.toLowerCase()];
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
  }

  function safeColor(value) {
    if (/^[0-9a-f]{6}$/i.test(value)) return "#" + value;
    return /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(value) ? value : null;
  }

  // 마크업을 [줄][조각] 구조로 바꾼다. 화면에는 textContent로만 넣으므로 태그는 실행되지 않는다.
  // br, i, b, u, font color만 살리고 다른 태그는 버린다.
  function toLines(markup) {
    const lines = [[]];
    const style = { i: 0, b: 0, u: 0 };
    const colors = [];
    const push = (raw) => {
      const text = decodeEntities(raw);
      if (!text) return;
      const run = { text };
      if (style.i) run.i = true;
      if (style.b) run.b = true;
      if (style.u) run.u = true;
      const color = colors[colors.length - 1];
      if (color) run.color = color;
      lines[lines.length - 1].push(run);
    };
    const source = markup.replace(/\{\\[^}]*\}/g, ""); // {\an8} 같은 ASS 지시자
    const tag = /<(\/?)([a-z][a-z0-9]*)\b([^<>]*)>/gi;
    let last = 0;
    let m;
    while ((m = tag.exec(source))) {
      push(source.slice(last, m.index));
      last = tag.lastIndex;
      const closing = m[1] === "/";
      const name = m[2].toLowerCase();
      if (name === "br") lines.push([]);
      else if (name in style) style[name] = Math.max(0, style[name] + (closing ? -1 : 1));
      else if (name === "font") {
        if (closing) colors.pop();
        else {
          const c = /color\s*=\s*["']?\s*(#?[a-z0-9]+)/i.exec(m[3]);
          colors.push(c ? safeColor(c[1]) : colors[colors.length - 1] || null);
        }
      }
    }
    push(source.slice(last));

    const blank = (line) => !line.some((r) => r.text.trim());
    while (lines.length && blank(lines[0])) lines.shift();
    while (lines.length && blank(lines[lines.length - 1])) lines.pop();
    return lines;
  }

  // SRT에는 언어 표시 규격이 없어서, 줄마다 쓰인 문자로 구분한다.
  // 같은 문자를 쓰는 언어끼리(영어와 프랑스어 등)는 나눌 수 없다.
  const SCRIPTS = [
    ["ko", "한국어", /\p{Script=Hangul}/u],
    ["ja", "日本語", /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
    ["zh", "中文", /\p{Script=Han}/u],
    ["ru", "키릴 문자", /\p{Script=Cyrillic}/u],
    ["ar", "아랍 문자", /\p{Script=Arabic}/u],
    ["th", "ไทย", /\p{Script=Thai}/u],
    ["latin", "로마자", /\p{Script=Latin}/u],
  ];
  const lineText = (line) => line.map((r) => r.text).join("");
  const scriptOf = (line) => SCRIPTS.find(([, , re]) => re.test(lineText(line)))?.[0];

  function splitLanguages(cues) {
    let tagged = cues.map((cue) => {
      const scripts = cue.lines.map(scriptOf);
      // 숫자나 기호만 있는 줄은 옆줄의 언어를 따른다.
      scripts.forEach((s, i) => (scripts[i] = s || scripts[i - 1] || scripts.find(Boolean)));
      return { cue, scripts };
    });
    const cuesWith = (id) => tagged.filter((t) => t.scripts.includes(id)).length;

    // 일본어 자막의 한자만 있는 줄이 중국어로 빠지지 않게 한다.
    const kana = cuesWith("ja");
    const both = tagged.filter((t) => t.scripts.includes("ja") && t.scripts.includes("zh")).length;
    if (kana >= cues.length * 0.2 && both < kana * 0.3) {
      tagged = tagged.map((t) => ({ cue: t.cue, scripts: t.scripts.map((s) => (s === "zh" ? "ja" : s)) }));
    }

    // 어쩌다 섞인 외국어(간판, 노래)는 별도 언어로 치지 않는다.
    const found = SCRIPTS.filter(([id]) => cuesWith(id) >= Math.max(2, cues.length * 0.2));

    const label = ([id, name]) => {
      if (id !== "latin") return name;
      const lines = tagged.flatMap((t) => t.cue.lines.filter((_, i) => t.scripts[i] === id).map(lineText));
      const english = lines.filter((l) => /\b(the|you|and|is|to|of|it|we|that|what)\b/i.test(l)).length;
      return english >= lines.length * 0.25 ? "English" : name;
    };

    // 언어 이름이 아닌 설명은 패널의 언어로 보여줄 수 있게 키를 함께 넘긴다.
    const keys = { latin: "latin", ru: "cyrillic", ar: "arabic" };
    const named = (script) => {
      const name = label(script);
      return name === script[1] && keys[script[0]] ? { label: name, labelKey: keys[script[0]] } : { label: name };
    };

    if (found.length < 2) {
      const main = SCRIPTS.slice().sort((a, b) => cuesWith(b[0]) - cuesWith(a[0]))[0];
      return [{ id: "srt", ...(cuesWith(main[0]) ? named(main) : { label: "SRT" }), cues }];
    }

    const tracks = found.map((script) => ({
      id: script[0],
      ...named(script),
      cues: tagged.flatMap(({ cue, scripts }) => {
        // 글자가 없는 자막(♪ 등)은 모든 언어에 남긴다.
        const lines = scripts.some(Boolean) ? cue.lines.filter((_, i) => scripts[i] === script[0]) : cue.lines;
        return lines.length ? [{ start: cue.start, end: cue.end, lines }] : [];
      }),
    }));
    return [{ id: "all", label: "전체 (원본 그대로)", labelKey: "all", cues }, ...tracks];
  }

  function parseSRT(text) {
    const source = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
    const time = "(\\d{1,2}):(\\d{1,2}):(\\d{1,2})[,.](\\d{1,3})";
    const timing = new RegExp("^\\s*" + time + "\\s*-->\\s*" + time);
    const ms = (h, m, s, f) => ((+h * 60 + +m) * 60 + +s) * 1000 + +f.padEnd(3, "0");

    const marks = [];
    let skipped = 0;
    source.forEach((line, index) => {
      if (!line.includes("-->")) return;
      const m = timing.exec(line);
      if (!m) skipped++;
      marks.push({ index, m });
    });

    const cues = [];
    marks.forEach(({ index, m }, i) => {
      if (!m) return;
      const next = marks[i + 1];
      const body = source.slice(index + 1, next ? next.index : source.length);
      const trim = () => {
        while (body.length && !body[body.length - 1].trim()) body.pop();
      };
      trim();
      // 다음 자막의 번호 줄은 본문이 아니다.
      if (next && body.length && /^\s*\d+\s*$/.test(body[body.length - 1])) {
        body.pop();
        trim();
      }
      const lines = toLines(body.join("<br>"));
      const start = ms(m[1], m[2], m[3], m[4]);
      const end = ms(m[5], m[6], m[7], m[8]);
      if (lines.length && end > start) cues.push({ start, end, lines });
    });

    cues.sort((a, b) => a.start - b.start);
    return { tracks: cues.length ? splitLanguages(cues) : [], skipped };
  }

  function parseSMI(text) {
    const source = text.replace(/^﻿/, "");

    // <STYLE> 안의 ".KRCC {Name:한국어; ...}"에서 언어 이름을 얻는다.
    const names = {};
    const rule = /\.([a-z0-9_-]+)\s*\{([^}]*)\}/gi;
    let m;
    while ((m = rule.exec(source))) {
      const name = /name\s*:\s*([^;]+)/i.exec(m[2]);
      if (name) names[m[1].toUpperCase()] = name[1].trim();
    }

    const body = source
      .replace(/<style\b[\s\S]*?<\/style>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/body>[\s\S]*$/i, "");

    const syncs = [];
    const sync = /<sync\b([^<>]*)>/gi;
    while ((m = sync.exec(body))) syncs.push({ at: m.index, from: sync.lastIndex, attrs: m[1] });

    const classes = new Map(); // class → [{start, markup}]
    let skipped = 0;
    syncs.forEach((s, i) => {
      const start = /start\s*=\s*["']?\s*(\d+)/i.exec(s.attrs);
      if (!start) {
        skipped++;
        return;
      }
      const chunk = body
        .slice(s.from, i + 1 < syncs.length ? syncs[i + 1].at : body.length)
        .replace(/<\/sync>/gi, "");

      // <P Class=..> 단위로 나눈다. P가 없으면 이름 없는 하나의 자막이다.
      const parts = chunk.split(/(<p\b[^<>]*>)/i);
      const found = [];
      if (parts[0].trim()) found.push(["", parts[0]]);
      for (let k = 1; k < parts.length; k += 2) {
        const cls = /class\s*=\s*["']?\s*([a-z0-9_-]+)/i.exec(parts[k]);
        found.push([cls ? cls[1].toUpperCase() : "", parts[k + 1] || ""]);
      }
      if (!found.length) found.push(["", ""]);

      for (const [cls, markup] of found) {
        if (!classes.has(cls)) classes.set(cls, []);
        // 원문의 줄바꿈은 공백이고, 화면 줄바꿈은 <br>뿐이다.
        classes.get(cls).push({
          start: +start[1],
          markup: markup.replace(/<\/p>/gi, "").replace(/\s*[\r\n]+\s*/g, " ").trim(),
        });
      }
    });

    const tracks = [];
    for (const [cls, entries] of classes) {
      entries.sort((a, b) => a.start - b.start);
      const cues = [];
      let j = 0;
      entries.forEach((e, i) => {
        const lines = toLines(e.markup);
        if (!lines.length) return; // 빈 SYNC(&nbsp;)는 앞 자막의 끝만 알려준다.
        j = Math.max(j, i + 1);
        while (j < entries.length && entries[j].start <= e.start) j++;
        const end = j < entries.length ? entries[j].start : e.start + LAST_CUE_MS;
        cues.push({ start: e.start, end, lines });
      });
      if (cues.length) {
        tracks.push({ id: cls || "default", label: names[cls] || CLASS_NAMES[cls] || cls || "SMI", cues });
      }
    }
    return { tracks, skipped };
  }

  function parse(fileName, text) {
    const isSMI = /\.(smi|sami)$/i.test(fileName) || /<sami\b|<sync\b/i.test(text.slice(0, 4000));
    return isSMI ? parseSMI(text) : parseSRT(text);
  }

  // 시각 t(ms)에 보여야 하는 자막. cues는 start 순서다.
  function createLookup(cues) {
    const maxEnd = [];
    cues.forEach((c, i) => maxEnd.push(Math.max(c.end, i ? maxEnd[i - 1] : 0)));
    return function (t) {
      let lo = 0;
      let hi = cues.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cues[mid].start <= t) lo = mid + 1;
        else hi = mid;
      }
      const active = [];
      for (let i = lo - 1; i >= 0 && maxEnd[i] > t; i--) {
        if (cues[i].end > t) active.unshift(cues[i]);
      }
      return active;
    };
  }

  const api = { decode, parse, parseSRT, parseSMI, createLookup };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SubtitleParser = api;
})(this);
