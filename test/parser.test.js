const test = require("node:test");
const assert = require("node:assert");
const P = require("../extension/parser.js");

const plain = (cue) => cue.lines.map((l) => l.map((r) => r.text).join(""));

test("SRT: 시각, 여러 줄, 태그, 번호 줄", () => {
  const { tracks, skipped } = P.parseSRT(
    "﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>첫 줄</i>\r\n둘째 줄\r\n\r\n" +
      "2\r\n00:01:02.5 --> 00:01:05,000 X1:10\r\n{\\an8}<font color=\"#ff0000\">빨강</font> &amp; 42\r\n"
  );
  const [a, b] = tracks[0].cues;
  assert.deepStrictEqual([a.start, a.end], [1000, 2500]);
  assert.deepStrictEqual(plain(a), ["첫 줄", "둘째 줄"]);
  assert.strictEqual(a.lines[0][0].i, true);
  assert.deepStrictEqual([b.start, b.end], [62500, 65000]);
  assert.deepStrictEqual(plain(b), ["빨강 & 42"]);
  assert.strictEqual(b.lines[0][0].color, "#ff0000");
  assert.strictEqual(skipped, 0);
});

test("SRT: 빈 줄 없이 붙은 자막과 깨진 시각", () => {
  const { tracks, skipped } = P.parseSRT(
    "1\n00:00:01,000 --> 00:00:02,000\nA\n2\n00:00:03,000 --> 00:00:04,000\nB\n3\n00:00:xx --> 00:00:09,000\nC"
  );
  assert.deepStrictEqual(tracks[0].cues.map(plain), [["A"], ["B"]]);
  assert.strictEqual(skipped, 1);
});

const SMI = `<SAMI><HEAD><STYLE TYPE="text/css"><!--
P { margin-left:8pt; }
.KRCC {Name:한국어; lang:ko-KR; SAMIType:CC;}
.ENCC {Name:영어; lang:en-US; SAMIType:CC;}
--></STYLE></HEAD><BODY>
<SYNC Start=1000><P Class=KRCC>안녕<br>하세요
<SYNC Start=1000><P Class=ENCC>Hello
there
<SYNC Start=3000><P Class=KRCC>&nbsp;
<SYNC Start=5000><P Class=KRCC><font color=yellow>끝</font></P></SYNC>
<SYNC><P Class=KRCC>시각 없음
</BODY></SAMI>`;

test("SMI: 언어별 분리, 지움 SYNC, 마지막 4초", () => {
  const { tracks, skipped } = P.parse("a.smi", SMI);
  assert.deepStrictEqual(tracks.map((t) => t.label), ["한국어", "영어"]);
  const [ko, en] = tracks;
  assert.deepStrictEqual(ko.cues.map((c) => [c.start, c.end]), [[1000, 3000], [5000, 9000]]);
  assert.deepStrictEqual(plain(ko.cues[0]), ["안녕", "하세요"]);
  assert.strictEqual(ko.cues[1].lines[0][0].color, "yellow");
  assert.deepStrictEqual(plain(en.cues[0]), ["Hello there"]);
  assert.strictEqual(en.cues[0].end, 5000);
  assert.strictEqual(skipped, 1);
});

test("SMI: 태그는 글자 조각으로만 남고 스크립트는 만들어지지 않는다", () => {
  const { tracks } = P.parseSMI('<SYNC Start=0><P><img src=x onerror=alert(1)>ok &lt;script&gt;');
  assert.deepStrictEqual(plain(tracks[0].cues[0]), ["ok <script>"]);
});

// Node의 euc-kr 디코더는 CP949 확장 글자를 모른다. 그 부분은 Firefox 검증(test/e2e)에서 본다.
test("인코딩: UTF-8, CP949, UTF-16LE BOM", () => {
  assert.strictEqual(P.decode(new TextEncoder().encode("한글")).text, "한글");
  const cp949 = P.decode(Uint8Array.from([0xc7, 0xd1, 0xb1, 0xdb]));
  assert.deepStrictEqual([cp949.encoding, cp949.text], ["euc-kr", "한글"]);
  const utf16 = P.decode(Uint8Array.from([0xff, 0xfe, 0x5c, 0xd5, 0x00, 0xae]));
  assert.deepStrictEqual([utf16.encoding, utf16.text], ["utf-16le", "한글"]);
});

test("조회: 경계와 겹치는 자막", () => {
  const at = P.createLookup([
    { start: 0, end: 10000 },
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000 },
  ]);
  assert.strictEqual(at(1500).length, 2);
  assert.strictEqual(at(2000).length, 1);
  assert.strictEqual(at(3000).length, 2);
  assert.strictEqual(at(10000).length, 0);
  assert.strictEqual(at(-1).length, 0);
});

const srt = (blocks) =>
  blocks.map((lines, i) => `${i + 1}\n00:00:${String(i).padStart(2, "0")},000 --> 00:00:${String(i).padStart(2, "0")},900\n${lines}\n`).join("\n");

test("SRT 한 언어: 언어 이름만 알려주고 나누지 않는다", () => {
  const { tracks } = P.parseSRT(srt(["What is the plan?", "We go to the north.", "안녕", "Are you ready?", "No.", "Yes, it is."]));
  assert.deepStrictEqual(tracks.map((t) => [t.label, t.cues.length]), [["English", 6]]);
});

test("SRT 두 언어가 한 자막에: 언어별로 나눈다", () => {
  const { tracks } = P.parseSRT(srt(["<i>안녕 Paul</i>\nHello, Paul", "가자\nWe have to go", "♪", "1984\n물\nThe water"]));
  assert.deepStrictEqual(tracks.map((t) => t.label), ["전체 (원본 그대로)", "한국어", "English"]);
  const [all, ko, en] = tracks;
  assert.strictEqual(all.cues.length, 4);
  assert.deepStrictEqual(ko.cues.map(plain), [["안녕 Paul"], ["가자"], ["♪"], ["1984", "물"]]);
  assert.deepStrictEqual(en.cues.map(plain), [["Hello, Paul"], ["We have to go"], ["♪"], ["The water"]]);
  assert.strictEqual(ko.cues[0].lines[0][0].i, true);
});

test("SRT 언어가 자막 블록으로 번갈아 나오는 경우", () => {
  const { tracks } = P.parseSRT(srt(["你好", "Hello to you", "走吧", "Let us go to the city"]));
  assert.deepStrictEqual(tracks.slice(1).map((t) => [t.label, t.cues.length]), [["中文", 2], ["English", 2]]);
});

test("SRT 일본어의 한자 줄은 중국어로 나누지 않는다", () => {
  const { tracks } = P.parseSRT(srt(["行こう", "出発", "これは何ですか", "わかった"]));
  assert.deepStrictEqual(tracks.map((t) => t.label), ["日本語"]);
});
