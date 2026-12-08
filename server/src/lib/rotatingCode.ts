// Rotating beacon code. Same algorithm as tools/rotating-code/rotatingCode.mjs and the ESP32 firmware:
//   slot  = floor(unix_seconds / 30)
//   msg   = room_id (u16 BE) || slot (u64 BE)
//   minor = HMAC-SHA256(room_key, msg)[0..2] as u16 BE
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SLOT_SECONDS = 30;
const OFFSETS = [0, -1, 1] as const; // accept the previous and next slot for clock drift

export const slotFor = (unixSeconds: number): number => Math.floor(unixSeconds / SLOT_SECONDS);

export function parseKey(keyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error('room key must be exactly 64 hex characters');
  return Buffer.from(keyHex, 'hex');
}

export function buildMessage(roomId: number, slot: number): Buffer {
  const msg = Buffer.alloc(10);
  msg.writeUInt16BE(roomId, 0);
  msg.writeBigUInt64BE(BigInt(slot), 2);
  return msg;
}

function macPrefix(key: Buffer, roomId: number, slot: number): Buffer {
  return createHmac('sha256', key).update(buildMessage(roomId, slot)).digest().subarray(0, 2);
}

export function minorForSlot(keyHex: string, roomId: number, slot: number): number {
  return macPrefix(parseKey(keyHex), roomId, slot).readUInt16BE(0);
}

export function codeAt(keyHex: string, roomId: number, unixSeconds: number): number {
  return minorForSlot(keyHex, roomId, slotFor(unixSeconds));
}

export function verifyCode(
  keyHex: string,
  roomId: number,
  code: number,
  serverUnixSeconds: number,
): { ok: true; offset: number } | { ok: false } {
  const key = parseKey(keyHex);
  const given = Buffer.alloc(2);
  given.writeUInt16BE(code & 0xffff, 0);
  const now = slotFor(serverUnixSeconds);
  for (const offset of OFFSETS) {
    if (timingSafeEqual(macPrefix(key, roomId, now + offset), given)) return { ok: true, offset };
  }
  return { ok: false };
}

/**
 * A delayed check-in: does the code match one of the slots from `fromSlot` to `toSlot` (inclusive)?
 * Returns the matching slot closest to `preferSlot` (the slot the phone says it heard the code in).
 */
export function findSlot(
  keyHex: string,
  roomId: number,
  code: number,
  fromSlot: number,
  toSlot: number,
  preferSlot: number,
): number | null {
  const key = parseKey(keyHex);
  const given = Buffer.alloc(2);
  given.writeUInt16BE(code & 0xffff, 0);
  let best: number | null = null;
  for (let slot = fromSlot; slot <= toSlot; slot++) {
    if (!timingSafeEqual(macPrefix(key, roomId, slot), given)) continue;
    if (best === null || Math.abs(slot - preferSlot) < Math.abs(best - preferSlot)) best = slot;
  }
  return best;
}

export function keyFingerprint(keyHex: string): string {
  return createHash('sha256').update(parseKey(keyHex)).digest('hex').slice(0, 8);
}

export const generateKey = (): string => randomBytes(32).toString('hex');
