// Reference implementation of the beacon rotating code.
// The ESP32 firmware and the server MUST produce identical output for every test vector
// in ../../docs/test-vectors.json. See docs/03-beacon-firmware.md, "Rotating code".
//
//   slot  = floor(unix_time_seconds / 30)
//   msg   = room_id as 2 bytes big-endian || slot as 8 bytes big-endian
//   mac   = HMAC-SHA256(room_key, msg)        // room_key = 32 random bytes, unique per room
//   minor = first 2 bytes of mac, as big-endian uint16

import { createHash, createHmac } from "node:crypto";

export const SLOT_SECONDS = 30;

export function slotFor(unixSeconds) {
  if (!Number.isFinite(unixSeconds) || unixSeconds < 0) throw new RangeError("unixSeconds must be >= 0");
  return Math.floor(unixSeconds / SLOT_SECONDS);
}

export function buildMessage(roomId, slot) {
  if (!Number.isInteger(roomId) || roomId < 0 || roomId > 0xffff) throw new RangeError("roomId must be a uint16");
  const msg = Buffer.alloc(10);
  msg.writeUInt16BE(roomId, 0);
  msg.writeBigUInt64BE(BigInt(slot), 2);
  return msg;
}

export function parseKey(keyHex) {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("room key must be exactly 64 hex characters (32 bytes)");
  return Buffer.from(keyHex, "hex");
}

/** Returns every intermediate value, so a mismatch can be traced to the step that differs. */
export function computeCode(keyHex, roomId, unixSeconds) {
  const slot = slotFor(unixSeconds);
  const msg = buildMessage(roomId, slot);
  const mac = createHmac("sha256", parseKey(keyHex)).update(msg).digest();
  return { slot, msgHex: msg.toString("hex"), macHex: mac.toString("hex"), minor: mac.readUInt16BE(0) };
}

/** Server-side check: accept the code if it matches slot s-1, s or s+1 of the server clock. */
export function verifyCode(keyHex, roomId, code, serverUnixSeconds) {
  const s = slotFor(serverUnixSeconds);
  for (const offset of [0, -1, 1]) {
    const slot = s + offset;
    if (slot < 0) continue;
    const mac = createHmac("sha256", parseKey(keyHex)).update(buildMessage(roomId, slot)).digest();
    if (mac.readUInt16BE(0) === code) return { accepted: true, matchedSlotOffset: offset };
  }
  return { accepted: false, matchedSlotOffset: null };
}

/** First 8 hex chars of SHA-256(key bytes). Shown by the beacon's `show` command and stored on the server,
 *  so staff can confirm both hold the same key without ever seeing it. */
export function keyFingerprint(keyHex) {
  return createHash("sha256").update(parseKey(keyHex)).digest("hex").slice(0, 8);
}
