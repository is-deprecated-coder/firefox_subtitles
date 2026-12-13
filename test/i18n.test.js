const test = require("node:test");
const assert = require("node:assert");
const I = require("../extension/i18n.js");

test("두 언어의 문구 목록이 같다", () => {
  const { ko, en } = I.messages;
  assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(ko).sort());
  for (const key of Object.keys(ko)) assert.strictEqual(typeof en[key], typeof ko[key], key);
});

test("영어 문구에 한글이 남아 있지 않다", () => {
  for (const [key, message] of Object.entries(I.messages.en)) {
    const text = key === "korean" ? "" : I.translate("en", key, "1", "2");
    assert.doesNotMatch(text, /\p{Script=Hangul}/u, key);
  }
});

test("언어 고르기: 저장한 값이 우선, 없으면 브라우저 언어", () => {
  assert.strictEqual(I.pick("en", "ko-KR"), "en");
  assert.strictEqual(I.pick("ko", "en-US"), "ko");
  assert.strictEqual(I.pick(undefined, "ko-KR"), "ko");
  assert.strictEqual(I.pick(undefined, "ja"), "en");
  assert.strictEqual(I.pick("toString", "en-US"), "en");
});
