// Bluetooth Sync: byte layouts and crypto against the shared vectors (the firmware's host tests use the same file).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  buildInfo,
  buildResult,
  fingerprint8,
  openPackage,
  p256FromPrivate,
  parseInfo,
  parseResult,
  resultMacValid,
  sealPackage,
} from '../src/lib/beaconSync.js';
import { keyFingerprint } from '../src/lib/rotatingCode.js';

const v = JSON.parse(readFileSync(new URL('../../docs/sync-test-vectors.json', import.meta.url), 'utf8'));
const hex = (s: string) => Buffer.from(s, 'hex');

test('every shared vector case gets the expected status from the JavaScript beacon', () => {
  for (const c of v.cases) {
    const got = openPackage(hex(c.package), {
      deviceId: c.device_id,
      privateKey: hex(v.beacon_private_key),
      nonce: hex(c.nonce),
      claimedServerKey: c.claimed_server_key ? hex(c.claimed_server_key) : null,
    });
    assert.equal(got.status, c.expected, c.name);
  }
});

test('the ok package carries exactly the server settings, and the ok RESULT verifies', () => {
  const got = openPackage(hex(v.cases[0].package), { deviceId: v.device_id, privateKey: hex(v.beacon_private_key), nonce: hex(v.nonce), claimedServerKey: null });
  assert.equal(got.status, 'ok');
  assert.deepEqual(got.opened!.settings, v.settings);
  assert.equal(got.opened!.macKey.toString('hex'), v.mac_key);
  assert.equal(got.opened!.serverPublicKey.toString('hex'), v.server_public_key);

  const result = hex(v.ok_result);
  assert.ok(resultMacValid(result, hex(v.mac_key)));
  const parsed = parseResult(result);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.room, v.settings.room);
  assert.equal(parsed.keyFingerprint, v.key_fingerprint);
  // A changed byte breaks the MAC.
  const forged = Buffer.from(result);
  forged[19]! ^= 1;
  assert.ok(!resultMacValid(forged, hex(v.mac_key)));
});

test('the sealed package is repeatable for fixed inputs (only the signature is random)', () => {
  const again = sealPackage({
    deviceId: v.device_id,
    nonce: hex(v.nonce),
    beaconPublicKey: hex(v.beacon_public_key),
    settings: v.settings,
    serverPrivateKey: hex(v.server_private_key),
    ephemeralPrivateKey: hex(v.ephemeral_private_key),
    iv: hex(v.iv),
  });
  assert.equal(again.pkg.subarray(0, 241).toString('hex'), v.cases[0].package.slice(0, 482));
  assert.equal(again.macKey.toString('hex'), v.mac_key);
});

test('INFO from the vectors parses to the fields that built it', () => {
  const info = parseInfo(hex(v.info.hex));
  assert.equal(info.deviceId, v.device_id);
  assert.equal(info.name, 'IMS-E5F6');
  assert.equal(info.state, 'advertising');
  assert.equal(info.room, v.settings.room);
  assert.equal(info.keyFingerprint, keyFingerprint(v.settings.keyHex));
  assert.equal(info.serverKeyFingerprint, v.server_key_fingerprint);
  assert.equal(info.claimed, true);
  assert.equal(info.rtcPresent, true);
  assert.equal(info.wifiConfigured, false);
  assert.equal(info.clockSource, 'sync');
  assert.equal(info.unixMs, v.settings.unixMs);
  assert.equal(info.nonce.toString('hex'), v.nonce);
  assert.equal(info.firmware, '0.2.0');
  assert.equal(info.uptimeSeconds, 3600);
  assert.equal(buildInfo({ ...v.info.fields, nonce: hex(v.nonce), publicKey: hex(v.beacon_public_key) }).toString('hex'), v.info.hex);
});

test('parseInfo refuses anything else', () => {
  assert.throws(() => parseInfo(Buffer.alloc(127)));
  const wrongVersion = hex(v.info.hex);
  wrongVersion[0] = 2;
  assert.throws(() => parseInfo(wrongVersion));
});

test('a refused RESULT carries no MAC and does not verify', () => {
  const r = buildResult({ status: 'bad_signature', nonce: hex(v.nonce), room: 0, keyFingerprint: null, unixMs: 0, macKey: hex(v.mac_key) });
  assert.equal(parseResult(r).status, 'bad_signature');
  assert.ok(r.subarray(32).every((b) => b === 0));
  assert.ok(!resultMacValid(r, hex(v.mac_key)));
});

test('server key fingerprint is the first 8 hex of SHA-256(public key)', () => {
  assert.equal(fingerprint8(p256FromPrivate(hex(v.server_private_key)).publicKey), v.server_key_fingerprint);
});
