import { test } from "node:test";
import assert from "node:assert/strict";
import { signBody, verifySignature } from "../lib/verify.ts";

const SECRET = "onyx-secret";
const BODY = JSON.stringify({
  id: 1,
  topic: "vault.tick",
  source: "gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v1",
  payload: "tick-1",
  height: 1566572,
  pending: [1, 2],
});

test("a correctly signed body verifies as valid", () => {
  const sig = signBody(SECRET, BODY);
  const r = verifySignature(SECRET, BODY, sig);
  assert.equal(r.valid, true);
  assert.equal(r.expected, sig);
  assert.equal(r.received, sig);
});

test("a tampered body fails verification", () => {
  const sig = signBody(SECRET, BODY);
  const tampered = BODY.replace("tick-1", "tick-2");
  const r = verifySignature(SECRET, tampered, sig);
  assert.equal(r.valid, false);
});

test("a signature from the wrong secret fails", () => {
  const sig = signBody("some-other-secret", BODY);
  const r = verifySignature(SECRET, BODY, sig);
  assert.equal(r.valid, false);
});

test("a missing signature header fails cleanly", () => {
  const r = verifySignature(SECRET, BODY, null);
  assert.equal(r.valid, false);
  assert.equal(r.received, "");
});

test("a malformed (wrong-length) signature fails without throwing", () => {
  const r = verifySignature(SECRET, BODY, "sha256=deadbeef");
  assert.equal(r.valid, false);
});
