// Run: node --test tools/rotating-code/rotatingCode.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeCode, verifyCode } from "./rotatingCode.mjs";

const { vectors } = JSON.parse(readFileSync(new URL("../../docs/test-vectors.json", import.meta.url)));

test("every published vector reproduces", () => {
  for (const v of vectors) {
    const r = computeCode(v.room_key_hex, v.room_id, v.unix_time);
    assert.equal(r.msgHex, v.msg_hex, v.name);
    assert.equal(r.minor, v.minor, v.name);
  }
});

const KEY = vectors.find((v) => v.name.startsWith("class start")).room_key_hex;
const T0 = 1796441400; // slot start, 09:00:00 IST
const code = computeCode(KEY, 4660, T0).minor;

test("code is accepted in its own slot and one slot either side (clock drift)", () => {
  assert.equal(verifyCode(KEY, 4660, code, T0 - 30).accepted, true); // server clock 30 s behind
  assert.equal(verifyCode(KEY, 4660, code, T0 + 29).accepted, true);
  assert.equal(verifyCode(KEY, 4660, code, T0 + 59).accepted, true); // last accepted second
});

test("replay: a code is rejected 60 s after its slot began (test plan #7 uses ~120 s)", () => {
  assert.equal(verifyCode(KEY, 4660, code, T0 + 60).accepted, false);
  assert.equal(verifyCode(KEY, 4660, code, T0 + 120).accepted, false);
});

test("a code from one room is not valid for another room", () => {
  assert.equal(verifyCode(KEY, 4661, code, T0).accepted, false);
});

test("key fingerprint matches the published vectors", async () => {
  const { keyFingerprint } = await import("./rotatingCode.mjs");
  for (const v of vectors) assert.equal(keyFingerprint(v.room_key_hex), v.key_fingerprint, v.name);
});
