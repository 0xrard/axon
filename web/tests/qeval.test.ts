import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQevalData, unescapeGoString } from "../lib/qeval.ts";

function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}

test("parses an int result", () => {
  assert.equal(parseQevalData(b64("(42 int)")), 42);
  assert.equal(parseQevalData(b64("(0 int64)")), 0);
});

test("parses a bool result", () => {
  assert.equal(parseQevalData(b64("(true bool)")), true);
  assert.equal(parseQevalData(b64("(false bool)")), false);
});

test("parses and unescapes a JSON string result", () => {
  const payload = b64('("[{\\"id\\":1,\\"name\\":\\"vault\\"}]" string)');
  const v = parseQevalData(payload);
  assert.equal(typeof v, "string");
  assert.deepEqual(JSON.parse(v as string), [{ id: 1, name: "vault" }]);
});

test("unescapes Go string escapes", () => {
  assert.equal(unescapeGoString('"a\\nb"'), "a\nb");
  assert.equal(unescapeGoString('"say \\"hi\\""'), 'say "hi"');
  assert.equal(unescapeGoString('"back\\\\slash"'), "back\\slash");
  assert.equal(unescapeGoString('"\\u0041"'), "A");
});

test("rejects a malformed payload", () => {
  assert.throws(() => parseQevalData(b64("not-a-tuple")));
});
