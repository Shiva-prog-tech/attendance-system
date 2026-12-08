// Writes the shared test vectors for the Bluetooth sync (docs/03 §6):
//   docs/sync-test-vectors.json                       read by server/test/beaconSync.test.ts
//   firmware/test/test_sync/sync_vectors.h            read by the firmware host tests (pio test -e native)
// Every key here is a PUBLIC test key: never use them on a real beacon or server.
// Usage: npm run sync-vectors   (ECDSA signatures are randomised, so the signature bytes change on every run)
import { writeFileSync } from 'node:fs';

import { keyFingerprint } from '../src/lib/rotatingCode.js';
import {
  buildInfo,
  buildResult,
  fingerprint8,
  openPackage,
  p256FromPrivate,
  sealPackage,
  type BeaconSettings,
} from '../src/lib/beaconSync.js';
import { sign } from 'node:crypto';

const hex = (b: Buffer) => b.toString('hex');
const fill = (byte: number) => Buffer.alloc(32, byte);

const beacon = p256FromPrivate(fill(0x11));
const server = p256FromPrivate(fill(0x22));
const otherServer = p256FromPrivate(fill(0x33));
const ephemeral = fill(0x44);
const iv = Buffer.from('000102030405060708090a0b', 'hex');
const deviceId = 'A1B2C3D4E5F6';
const nonce = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const settings: BeaconSettings = {
  room: 4660,
  keyHex: '3f1c9a7e5b2d4c6e8a0b1d3f5e7c9a2b4d6f8e0a1c3b5d7f9e2a4c6b8d0f1e3a',
  unixMs: 1796441400123,
  uuid: '5E14B56C-C1CC-4E39-AD27-7569A20C3348',
  txPower: -6,
  measured: -59,
};

const seal = (s: BeaconSettings = settings) =>
  sealPackage({ deviceId, nonce, beaconPublicKey: beacon.publicKey, settings: s, serverPrivateKey: server.privateKey, ephemeralPrivateKey: ephemeral, iv });

// Re-sign after changing bytes, to reach the checks that come after the signature check.
const resign = (pkg: Buffer) => {
  const out = Buffer.from(pkg);
  sign('sha256', out.subarray(0, 241), { key: server.keyObject, dsaEncoding: 'ieee-p1363' }).copy(out, 241);
  return out;
};

const good = seal();
const flip = (pkg: Buffer, at: number) => {
  const out = Buffer.from(pkg);
  out[at]! ^= 0x01;
  return out;
};

interface Case {
  name: string;
  pkg: Buffer;
  deviceId: string;
  nonce: Buffer;
  claimedServerKey: Buffer | null;
  expected: string;
}

const cases: Case[] = [
  { name: 'ok: new beacon (not claimed yet)', pkg: good.pkg, deviceId, nonce, claimedServerKey: null, expected: 'ok' },
  { name: 'ok: beacon claimed by this server', pkg: good.pkg, deviceId, nonce, claimedServerKey: server.publicKey, expected: 'ok' },
  { name: 'beacon claimed by another server', pkg: good.pkg, deviceId, nonce, claimedServerKey: otherServer.publicKey, expected: 'wrong_server' },
  { name: 'old package (nonce changed)', pkg: good.pkg, deviceId, nonce: fill(0x55).subarray(0, 16), claimedServerKey: null, expected: 'stale_nonce' },
  { name: 'package for another beacon', pkg: good.pkg, deviceId: 'A1B2C3D4E5F7', nonce, claimedServerKey: null, expected: 'wrong_device' },
  { name: 'ciphertext changed in transit', pkg: flip(good.pkg, 170), deviceId, nonce, claimedServerKey: null, expected: 'bad_signature' },
  { name: 'signature changed in transit', pkg: flip(good.pkg, 300), deviceId, nonce, claimedServerKey: null, expected: 'bad_signature' },
  { name: 'GCM tag wrong but signed', pkg: resign(flip(good.pkg, 230)), deviceId, nonce, claimedServerKey: null, expected: 'decrypt_failed' },
  { name: 'tx power not allowed', pkg: seal({ ...settings, txPower: 5 }).pkg, deviceId, nonce, claimedServerKey: null, expected: 'bad_values' },
  { name: 'clock before 2023', pkg: seal({ ...settings, unixMs: 1600000000000 }).pkg, deviceId, nonce, claimedServerKey: null, expected: 'bad_values' },
  { name: 'one byte short', pkg: good.pkg.subarray(0, 304), deviceId, nonce, claimedServerKey: null, expected: 'bad_format' },
];

// The JavaScript beacon must agree with every expectation before anything is written.
for (const c of cases) {
  const got = openPackage(c.pkg, { deviceId: c.deviceId, privateKey: beacon.privateKey, nonce: c.nonce, claimedServerKey: c.claimedServerKey });
  if (got.status !== c.expected) throw new Error(`${c.name}: expected ${c.expected}, got ${got.status}`);
}

const okResult = buildResult({ status: 'ok', nonce, room: settings.room, keyFingerprint: keyFingerprint(settings.keyHex), unixMs: settings.unixMs, macKey: good.macKey });

const infoFields = {
  deviceId,
  state: 'advertising' as const,
  flags: { hasRoom: true, hasKey: true, clockValid: true, claimed: true, rtcPresent: true, wifiConfigured: false },
  clockSource: 'sync' as const,
  room: settings.room,
  keyFingerprint: keyFingerprint(settings.keyHex),
  unixMs: settings.unixMs,
  nonce,
  publicKey: beacon.publicKey,
  serverKeyFingerprint: fingerprint8(server.publicKey),
  uptimeSeconds: 3600,
  txPower: -6,
  measured: -59,
  firmware: '0.2.0',
};
const info = buildInfo(infoFields);

const json = {
  note: 'Bluetooth sync test vectors (docs/03 §6). PUBLIC test keys only. Regenerate: cd server && npm run sync-vectors',
  beacon_private_key: hex(beacon.privateKey),
  beacon_public_key: hex(beacon.publicKey),
  server_private_key: hex(server.privateKey),
  server_public_key: hex(server.publicKey),
  server_key_fingerprint: fingerprint8(server.publicKey),
  other_server_public_key: hex(otherServer.publicKey),
  ephemeral_private_key: hex(ephemeral),
  iv: hex(iv),
  device_id: deviceId,
  nonce: hex(nonce),
  settings,
  key_fingerprint: keyFingerprint(settings.keyHex),
  mac_key: hex(good.macKey),
  ok_result: hex(okResult),
  info: { fields: { ...infoFields, nonce: hex(nonce), publicKey: hex(beacon.publicKey) }, hex: hex(info) },
  cases: cases.map((c) => ({
    name: c.name,
    package: hex(c.pkg),
    device_id: c.deviceId,
    nonce: hex(c.nonce),
    claimed_server_key: c.claimedServerKey ? hex(c.claimedServerKey) : null,
    expected: c.expected,
  })),
};
writeFileSync(new URL('../../docs/sync-test-vectors.json', import.meta.url), JSON.stringify(json, null, 2) + '\n');

const STATUS_ENUM: Record<string, string> = {
  ok: 'beaconsync::Status::OK',
  bad_format: 'beaconsync::Status::BAD_FORMAT',
  wrong_device: 'beaconsync::Status::WRONG_DEVICE',
  stale_nonce: 'beaconsync::Status::STALE_NONCE',
  wrong_server: 'beaconsync::Status::WRONG_SERVER',
  bad_signature: 'beaconsync::Status::BAD_SIGNATURE',
  decrypt_failed: 'beaconsync::Status::DECRYPT_FAILED',
  bad_values: 'beaconsync::Status::BAD_VALUES',
};
const header = `// Generated by server/scripts/syncVectors.ts (npm run sync-vectors). Do not edit. PUBLIC test keys only.
#pragma once

#include "sync_protocol.h"

struct SyncCase {
  const char* name;
  const char* packageHex;
  const char* deviceIdHex;
  const char* nonceHex;
  const char* claimedServerKeyHex;  // "" = beacon not claimed yet
  beaconsync::Status expected;
};

static const char* const kBeaconPrivateKeyHex = "${hex(beacon.privateKey)}";
static const char* const kBeaconPublicKeyHex = "${hex(beacon.publicKey)}";
static const char* const kServerPublicKeyHex = "${hex(server.publicKey)}";
static const char* const kServerKeyFingerprintHex = "${fingerprint8(server.publicKey)}";
static const char* const kDeviceIdHex = "${deviceId}";
static const char* const kNonceHex = "${hex(nonce)}";
static const char* const kRoomKeyHex = "${settings.keyHex}";
static const char* const kUuidHex = "${settings.uuid.replaceAll('-', '')}";
static const uint16_t kRoom = ${settings.room};
static const uint64_t kUnixMs = ${settings.unixMs}ULL;
static const int8_t kTxPower = ${settings.txPower};
static const int8_t kMeasured = ${settings.measured};
static const char* const kMacKeyHex = "${hex(good.macKey)}";
static const char* const kOkResultHex = "${hex(okResult)}";
static const char* const kInfoHex = "${hex(info)}";
static const uint32_t kInfoUptime = ${infoFields.uptimeSeconds};
static const char* const kInfoFirmware = "${infoFields.firmware}";

static const SyncCase kSyncCases[] = {
${cases
  .map(
    (c) =>
      `    {"${c.name}",\n     "${hex(c.pkg)}",\n     "${c.deviceId}", "${hex(c.nonce)}",\n     "${c.claimedServerKey ? hex(c.claimedServerKey) : ''}",\n     ${STATUS_ENUM[c.expected]}},`,
  )
  .join('\n')}
};
`;
writeFileSync(new URL('../../firmware/test/test_sync/sync_vectors.h', import.meta.url), header);
console.log(`wrote docs/sync-test-vectors.json and firmware/test/test_sync/sync_vectors.h (${cases.length} cases)`);
