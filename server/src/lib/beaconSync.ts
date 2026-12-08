// Bluetooth "Sync" of a room beacon: the byte layouts and the cryptography (docs/03 §6).
// Same layouts as firmware/src/sync_protocol.h. Shared test vectors: docs/sync-test-vectors.json (npm run sync-vectors).
//
// IN SIMPLE WORDS
//   The dashboard connects to the beacon over Bluetooth, but it only carries messages: it never sees the room key.
//   1. INFO     beacon -> server  who it is (device ID, public key), its state, and a fresh random number (nonce)
//   2. PACKAGE  server -> beacon  room, room key, exact time, ... locked so only this beacon can open it
//                                 (ECDH + AES-GCM) and signed so the beacon knows it comes from this server (ECDSA)
//   3. RESULT   beacon -> server  "done, my key fingerprint is ...", with a MAC only the real beacon could make
//   The nonce makes every package single-use: a recorded package cannot be played back later.
import {
  createCipheriv,
  createDecipheriv, 
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';

export const INFO_LEN = 128;
export const PACKAGE_LEN = 305;
export const RESULT_LEN = 64;
export const PLAIN_LEN = 60;
const HKDF_INFO = 'ims-beacon-sync-v1';
const VERSION = 1;

// Byte offsets inside PACKAGE.
const P = { deviceId: 1, nonce: 7, serverKey: 23, ephemeralKey: 88, iv: 153, ciphertext: 165, tag: 225, signature: 241 } as const;

export const STATES = ['needs-sync', 'waiting-for-time', 'advertising'] as const;
export const CLOCK_SOURCES = ['none', 'ntp', 'manual', 'sync', 'rtc'] as const;
export const VALID_TX_POWER = [-12, -9, -6, -3, 0, 3, 6, 9] as const;

export const RESULT_STATUS: Record<number, string> = {
  0: 'idle',
  1: 'busy',
  2: 'ok',
  16: 'bad_format',
  17: 'wrong_device',
  18: 'stale_nonce',
  19: 'wrong_server',
  20: 'bad_signature',
  21: 'decrypt_failed',
  22: 'bad_values',
  23: 'save_failed',
};

export interface BeaconInfo {
  deviceId: string; // 12 hex, upper case: the ESP32's factory MAC address
  name: string; // what Bluetooth shows: IMS-<last 4 hex of deviceId>
  state: (typeof STATES)[number];
  hasRoom: boolean;
  hasKey: boolean;
  clockValid: boolean;
  claimed: boolean; // has been synced by a server before (it then trusts only that server)
  rtcPresent: boolean; // battery clock module fitted
  wifiConfigured: boolean;
  clockSource: (typeof CLOCK_SOURCES)[number];
  room: number | null;
  keyFingerprint: string | null; // 8 hex, same as rotatingCode.keyFingerprint
  unixMs: number | null;
  nonce: Buffer; // 16 bytes
  publicKey: Buffer; // 65 bytes, P-256 uncompressed
  serverKeyFingerprint: string | null; // 8 hex of SHA-256(server public key)
  uptimeSeconds: number;
  txPower: number;
  measured: number;
  firmware: string;
}

export interface BeaconSettings {
  room: number;
  keyHex: string;
  unixMs: number;
  uuid: string; // campus iBeacon UUID, 8-4-4-4-12
  txPower: number;
  measured: number;
}

const hex8 = (b: Buffer): string | null => (b.every((x) => x === 0) ? null : b.toString('hex'));

export const fingerprint8 = (data: Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 8);

export const beaconName = (deviceId: string): string => `IMS-${deviceId.slice(-4).toUpperCase()}`;

/** Throws on anything that is not a version-1 INFO block. */
export function parseInfo(buf: Buffer): BeaconInfo {
  if (buf.length !== INFO_LEN) throw new Error(`INFO must be ${INFO_LEN} bytes, got ${buf.length}`);
  if (buf[0] !== VERSION) throw new Error(`unknown INFO version ${buf[0]}`);
  const state = STATES[buf[7]!];
  const clockSource = CLOCK_SOURCES[buf[9]!];
  if (!state || !clockSource) throw new Error('INFO has an unknown state');
  const publicKey = Buffer.from(buf.subarray(40, 105));
  if (publicKey[0] !== 0x04) throw new Error('INFO public key is not an uncompressed P-256 point');
  const flags = buf[8]!;
  const deviceId = buf.subarray(1, 7).toString('hex').toUpperCase();
  const unix = buf.readBigUInt64BE(16);
  const hasRoom = (flags & 1) !== 0;
  return {
    deviceId,
    name: beaconName(deviceId),
    state,
    hasRoom,
    hasKey: (flags & 2) !== 0,
    clockValid: (flags & 4) !== 0,
    claimed: (flags & 8) !== 0,
    rtcPresent: (flags & 16) !== 0,
    wifiConfigured: (flags & 32) !== 0,
    clockSource,
    room: hasRoom ? buf.readUInt16BE(10) : null,
    keyFingerprint: hex8(buf.subarray(12, 16)),
    unixMs: unix === 0n ? null : Number(unix),
    nonce: Buffer.from(buf.subarray(24, 40)),
    publicKey,
    serverKeyFingerprint: hex8(buf.subarray(105, 109)),
    uptimeSeconds: buf.readUInt32BE(109),
    txPower: buf.readInt8(113),
    measured: buf.readInt8(114),
    firmware: buf.subarray(115, 128).toString('latin1').replace(/\0.*$/s, ''),
  };
}

export function parseUuid(uuid: string): Buffer {
  if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(uuid)) throw new Error('uuid must look like 8-4-4-4-12 hex');
  return Buffer.from(uuid.replaceAll('-', ''), 'hex');
}

const b64url = (b: Buffer) => b.toString('base64url');

/** P-256 key pair from a raw 32-byte private key. */
export function p256FromPrivate(privateKey: Buffer): { privateKey: Buffer; publicKey: Buffer; keyObject: KeyObject } {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  const publicKey = ecdh.getPublicKey(); // 04 || x || y
  const keyObject = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64url(privateKey), x: b64url(publicKey.subarray(1, 33)), y: b64url(publicKey.subarray(33, 65)) },
    format: 'jwk',
  });
  return { privateKey, publicKey, keyObject };
}

export function p256PublicKeyObject(publicKey: Buffer): KeyObject {
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64url(publicKey.subarray(1, 33)), y: b64url(publicKey.subarray(33, 65)) }, format: 'jwk' });
}

/** A fresh random P-256 private key (valid scalar). */
export function generateP256PrivateKey(): Buffer {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return ecdh.getPrivateKey();
}

/** ECDH shared secret -> 32-byte AES key and 32-byte MAC key. */
export function deriveSyncKeys(shared: Buffer, nonce: Buffer): { encKey: Buffer; macKey: Buffer } {
  const okm = Buffer.from(hkdfSync('sha256', shared, nonce, HKDF_INFO, 64));
  return { encKey: okm.subarray(0, 32), macKey: okm.subarray(32, 64) };
}

export function encodeSettings(s: BeaconSettings): Buffer {
  if (!Number.isInteger(s.room) || s.room < 0 || s.room > 65535) throw new Error('room must be 0-65535');
  if (!/^[0-9a-fA-F]{64}$/.test(s.keyHex)) throw new Error('room key must be 64 hex characters');
  const plain = Buffer.alloc(PLAIN_LEN);
  plain.writeUInt16BE(s.room, 0);
  Buffer.from(s.keyHex, 'hex').copy(plain, 2);
  plain.writeBigUInt64BE(BigInt(Math.round(s.unixMs)), 34);
  parseUuid(s.uuid).copy(plain, 42);
  plain.writeInt8(s.txPower, 58);
  plain.writeInt8(s.measured, 59);
  return plain;
}

export interface SealInput {
  deviceId: string;
  nonce: Buffer;
  beaconPublicKey: Buffer;
  settings: BeaconSettings;
  serverPrivateKey: Buffer;
  // Tests pass these for repeatable output; normally random.
  ephemeralPrivateKey?: Buffer;
  iv?: Buffer;
}

/** Builds the 305-byte PACKAGE. macKey is kept by the server to check the beacon's RESULT. */
export function sealPackage(input: SealInput): { pkg: Buffer; macKey: Buffer } {
  const server = p256FromPrivate(input.serverPrivateKey);
  const ecdh = createECDH('prime256v1');
  if (input.ephemeralPrivateKey) ecdh.setPrivateKey(input.ephemeralPrivateKey);
  else ecdh.generateKeys();
  const shared = ecdh.computeSecret(input.beaconPublicKey); // x coordinate, 32 bytes (throws on a bad point)
  const { encKey, macKey } = deriveSyncKeys(shared, input.nonce);
  const iv = input.iv ?? randomBytes(12);

  const pkg = Buffer.alloc(PACKAGE_LEN);
  pkg[0] = VERSION;
  Buffer.from(input.deviceId, 'hex').copy(pkg, P.deviceId);
  input.nonce.copy(pkg, P.nonce);
  server.publicKey.copy(pkg, P.serverKey);
  ecdh.getPublicKey().copy(pkg, P.ephemeralKey);
  iv.copy(pkg, P.iv);

  const cipher = createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(pkg.subarray(0, P.ciphertext));
  const ciphertext = Buffer.concat([cipher.update(encodeSettings(input.settings)), cipher.final()]);
  ciphertext.copy(pkg, P.ciphertext);
  cipher.getAuthTag().copy(pkg, P.tag);

  const signature = sign('sha256', pkg.subarray(0, P.signature), { key: server.keyObject, dsaEncoding: 'ieee-p1363' });
  signature.copy(pkg, P.signature);
  return { pkg, macKey };
}

export interface BeaconResult {
  status: string;
  nonce: Buffer;
  room: number;
  keyFingerprint: string | null;
  unixMs: number;
  mac: Buffer;
}

export function parseResult(buf: Buffer): BeaconResult {
  if (buf.length !== RESULT_LEN) throw new Error(`RESULT must be ${RESULT_LEN} bytes, got ${buf.length}`);
  if (buf[0] !== VERSION) throw new Error(`unknown RESULT version ${buf[0]}`);
  return {
    status: RESULT_STATUS[buf[1]!] ?? `unknown_${buf[1]}`,
    nonce: Buffer.from(buf.subarray(2, 18)),
    room: buf.readUInt16BE(18),
    keyFingerprint: hex8(buf.subarray(20, 24)),
    unixMs: Number(buf.readBigUInt64BE(24)),
    mac: Buffer.from(buf.subarray(32, 64)),
  };
}

/** True if the RESULT's MAC was made with this sync's macKey: only the beacon that opened the package can do that. */
export function resultMacValid(buf: Buffer, macKey: Buffer): boolean {
  if (buf.length !== RESULT_LEN) return false;
  const expected = createHmac('sha256', macKey).update(buf.subarray(0, 32)).digest();
  return timingSafeEqual(expected, buf.subarray(32, 64));
}

// --- the beacon's side, in JavaScript: used by the tests and the vector generator --------------------------
// The firmware does the same in C++ (firmware/src/sync_protocol.cpp); the shared vectors keep the two in step.

export interface OpenedPackage {
  settings: BeaconSettings;
  serverPublicKey: Buffer;
  macKey: Buffer;
}

export function openPackage(
  pkg: Buffer,
  beacon: { deviceId: string; privateKey: Buffer; nonce: Buffer; claimedServerKey: Buffer | null },
): { status: string; opened?: OpenedPackage } {
  if (pkg.length !== PACKAGE_LEN || pkg[0] !== VERSION) return { status: 'bad_format' };
  if (pkg.subarray(P.deviceId, P.nonce).toString('hex').toUpperCase() !== beacon.deviceId.toUpperCase()) return { status: 'wrong_device' };
  if (!pkg.subarray(P.nonce, P.serverKey).equals(beacon.nonce)) return { status: 'stale_nonce' };
  const serverPublicKey = Buffer.from(pkg.subarray(P.serverKey, P.ephemeralKey));
  if (beacon.claimedServerKey && !beacon.claimedServerKey.equals(serverPublicKey)) return { status: 'wrong_server' };
  let signed = false;
  try {
    signed = verify('sha256', pkg.subarray(0, P.signature), { key: p256PublicKeyObject(serverPublicKey), dsaEncoding: 'ieee-p1363' }, pkg.subarray(P.signature));
  } catch {
    signed = false;
  }
  if (!signed) return { status: 'bad_signature' };
  let plain: Buffer;
  let macKey: Buffer;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(beacon.privateKey);
    const keys = deriveSyncKeys(ecdh.computeSecret(pkg.subarray(P.ephemeralKey, P.iv)), beacon.nonce);
    macKey = keys.macKey;
    const decipher = createDecipheriv('aes-256-gcm', keys.encKey, pkg.subarray(P.iv, P.ciphertext));
    decipher.setAAD(pkg.subarray(0, P.ciphertext));
    decipher.setAuthTag(pkg.subarray(P.tag, P.signature));
    plain = Buffer.concat([decipher.update(pkg.subarray(P.ciphertext, P.tag)), decipher.final()]);
  } catch {
    return { status: 'decrypt_failed' };
  }
  const txPower = plain.readInt8(58);
  const measured = plain.readInt8(59);
  const unixMs = Number(plain.readBigUInt64BE(34));
  if (!(VALID_TX_POWER as readonly number[]).includes(txPower) || measured < -100 || measured > 0) return { status: 'bad_values' };
  if (unixMs <= 1700000000 * 1000 || unixMs > 0x7fffffff * 1000) return { status: 'bad_values' };
  const u = plain.subarray(42, 58).toString('hex').toUpperCase();
  return {
    status: 'ok',
    opened: {
      settings: {
        room: plain.readUInt16BE(0),
        keyHex: plain.subarray(2, 34).toString('hex'),
        unixMs,
        uuid: `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`,
        txPower,
        measured,
      },
      serverPublicKey,
      macKey,
    },
  };
}

const STATUS_CODE = Object.fromEntries(Object.entries(RESULT_STATUS).map(([k, v]) => [v, Number(k)])) as Record<string, number>;

export function buildResult(r: { status: string; nonce: Buffer; room: number; keyFingerprint: string | null; unixMs: number; macKey: Buffer | null }): Buffer {
  const buf = Buffer.alloc(RESULT_LEN);
  buf[0] = VERSION;
  buf[1] = STATUS_CODE[r.status] ?? 16;
  r.nonce.copy(buf, 2);
  buf.writeUInt16BE(r.room, 18);
  if (r.keyFingerprint) Buffer.from(r.keyFingerprint, 'hex').copy(buf, 20);
  buf.writeBigUInt64BE(BigInt(Math.round(r.unixMs)), 24);
  if (r.status === 'ok' && r.macKey) createHmac('sha256', r.macKey).update(buf.subarray(0, 32)).digest().copy(buf, 32);
  return buf;
}

export interface InfoFields {
  deviceId: string;
  state: (typeof STATES)[number];
  flags: { hasRoom?: boolean; hasKey?: boolean; clockValid?: boolean; claimed?: boolean; rtcPresent?: boolean; wifiConfigured?: boolean };
  clockSource: (typeof CLOCK_SOURCES)[number];
  room: number;
  keyFingerprint: string | null;
  unixMs: number;
  nonce: Buffer;
  publicKey: Buffer;
  serverKeyFingerprint: string | null;
  uptimeSeconds: number;
  txPower: number;
  measured: number;
  firmware: string;
}

export function buildInfo(f: InfoFields): Buffer {
  const buf = Buffer.alloc(INFO_LEN);
  buf[0] = VERSION;
  Buffer.from(f.deviceId, 'hex').copy(buf, 1);
  buf[7] = STATES.indexOf(f.state);
  const fl = f.flags;
  buf[8] = (fl.hasRoom ? 1 : 0) | (fl.hasKey ? 2 : 0) | (fl.clockValid ? 4 : 0) | (fl.claimed ? 8 : 0) | (fl.rtcPresent ? 16 : 0) | (fl.wifiConfigured ? 32 : 0);
  buf[9] = CLOCK_SOURCES.indexOf(f.clockSource);
  buf.writeUInt16BE(f.room, 10);
  if (f.keyFingerprint) Buffer.from(f.keyFingerprint, 'hex').copy(buf, 12);
  buf.writeBigUInt64BE(BigInt(Math.round(f.unixMs)), 16);
  f.nonce.copy(buf, 24);
  f.publicKey.copy(buf, 40);
  if (f.serverKeyFingerprint) Buffer.from(f.serverKeyFingerprint, 'hex').copy(buf, 105);
  buf.writeUInt32BE(f.uptimeSeconds, 109);
  buf.writeInt8(f.txPower, 113);
  buf.writeInt8(f.measured, 114);
  buf.write(f.firmware.slice(0, 12), 115, 'latin1');
  return buf;
}
