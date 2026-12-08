// Bluetooth Sync of a gate's beacon, server side (docs/03 §6). The dashboard relays bytes; this file decides.
//   prepareSync  INFO from the beacon + which gate -> a sealed PACKAGE for that one beacon
//   confirmSync  RESULT from the beacon -> checked -> the gate records its beacon as set up
import { config } from '../config.js';
import {
  fingerprint8,
  generateP256PrivateKey,
  p256FromPrivate,
  parseInfo,
  parseResult,
  resultMacValid,
  sealPackage,
  VALID_TX_POWER,
  beaconName,
  type BeaconInfo,
} from '../lib/beaconSync.js';
import { HttpError } from '../lib/http.js';
import { keyFingerprint } from '../lib/rotatingCode.js';
import { BeaconSync, Gate, ServerSecret } from '../models/index.js';
import { publish } from './events.js';

const SYNC_TTL_MS = 5 * 60 * 1000;
const SIGNING_KEY_ID = 'beacon-signing-key';
const DEFAULT_TX_POWER = -6;
const DEFAULT_MEASURED = -59;

let cachedKey: ReturnType<typeof p256FromPrivate> | null = null;

/** The key beacons trust after their first Sync: from BEACON_SIGNING_KEY, else made once and kept in the database. */
export async function signingKey() {
  if (cachedKey) return cachedKey;
  let hex = config.beaconSigningKey;
  if (hex && !/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('BEACON_SIGNING_KEY must be 64 hex characters');
  if (!hex) {
    // Insert-if-missing, so two requests at once cannot make two different keys.
    const doc = await ServerSecret.findOneAndUpdate(
      { _id: SIGNING_KEY_ID },
      { $setOnInsert: { value: generateP256PrivateKey().toString('hex') } },
      { upsert: true, returnDocument: 'after' },
    ).lean();
    hex = doc!.value;
  }
  cachedKey = p256FromPrivate(Buffer.from(hex, 'hex'));
  return cachedKey;
}

export function beaconSummary(info: BeaconInfo) {
  return {
    deviceId: info.deviceId,
    name: info.name,
    state: info.state,
    firmware: info.firmware,
    room: info.room,
    keyFingerprint: info.keyFingerprint,
    claimed: info.claimed,
    rtc: info.rtcPresent,
    clockValid: info.clockValid,
    clockSource: info.clockSource,
  };
}

function readInfo(infoHex: string): BeaconInfo {
  try {
    return parseInfo(Buffer.from(infoHex, 'hex'));
  } catch {
    throw new HttpError(400, 'That device did not answer like an IMS beacon. Pick a name starting with IMS-, or update its firmware.');
  }
}

export async function prepareSync(input: { infoHex: string; roomId: number; confirm: boolean; admin: string }) {
  const info = readInfo(input.infoHex);
  const gate = await Gate.findOne({ roomId: input.roomId }).select('+keyHex');
  if (!gate) throw new HttpError(404, 'Gate not found');
  const key = await signingKey();

  // 1. Already trusts another server? Only a factory reset at the beacon can change that.
  if (info.claimed && info.serverKeyFingerprint !== fingerprint8(key.publicKey)) {
    throw new HttpError(
      409,
      `${info.name} was set up by a different server, so it will not accept this one. Hold its BOOT button for 10 seconds (the light flickers, then it restarts), then press Sync again.`,
      { reason: 'other_server', beacon: beaconSummary(info) },
    );
  }

  // 2. Moving a beacon between gates, or replacing a gate's beacon, must be on purpose.
  if (!input.confirm) {
    const elsewhere = await Gate.findOne({ 'beacon.deviceId': info.deviceId, roomId: { $ne: input.roomId } }).lean();
    if (elsewhere) {
      throw new HttpError(409, `${info.name} is the beacon of ${elsewhere.name}. Move it to ${gate.name}? ${elsewhere.name} will then have no beacon.`, {
        reason: 'beacon_in_use',
        otherGate: { roomId: elsewhere.roomId, name: elsewhere.name },
        beacon: beaconSummary(info),
      });
    }
    const current = gate.beacon?.deviceId;
    if (current && current !== info.deviceId) {
      throw new HttpError(409, `${gate.name} already has beacon ${beaconName(current)}. Replace it with ${info.name}? The old one will stop working for this gate.`, {
        reason: 'gate_has_beacon',
        currentBeacon: beaconName(current),
        beacon: beaconSummary(info),
      });
    }
  }

  // 3. Seal the settings for this beacon and this connection (its nonce).
  //    Transmit power: what staff chose for this gate (smaller range for a classroom), else what the beacon has.
  const beaconTx = (VALID_TX_POWER as readonly number[]).includes(info.txPower) ? info.txPower : DEFAULT_TX_POWER;
  const txPower = gate.txPower != null && (VALID_TX_POWER as readonly number[]).includes(gate.txPower) ? gate.txPower : beaconTx;
  // The signal at 1 m moves with the power, about dB for dB.
  const measuredNow = info.measured >= -100 && info.measured <= 0 ? info.measured : DEFAULT_MEASURED;
  const measured = Math.max(-100, Math.min(0, measuredNow + (txPower - beaconTx)));
  const { pkg, macKey } = sealPackage({
    deviceId: info.deviceId,
    nonce: info.nonce,
    beaconPublicKey: info.publicKey,
    serverPrivateKey: key.privateKey,
    settings: { room: gate.roomId, keyHex: gate.keyHex, unixMs: Date.now(), uuid: config.beaconUuid, txPower, measured },
  });

  const session = await BeaconSync.create({
    deviceId: info.deviceId,
    roomId: gate.roomId,
    nonce: info.nonce.toString('hex'),
    macKey: macKey.toString('hex'),
    keyFingerprint: keyFingerprint(gate.keyHex),
    publicKey: info.publicKey.toString('hex'),
    firmware: info.firmware,
    rtc: info.rtcPresent,
    createdBy: input.admin,
    expiresAt: new Date(Date.now() + SYNC_TTL_MS),
  });
  return { syncId: session.id as string, package: pkg.toString('hex'), beacon: beaconSummary(info) };
}

// What the beacon's refusal means, for staff.
const REFUSALS: Record<string, string> = {
  bad_format: 'The settings did not arrive complete. Stay close to the beacon and press Sync again.',
  wrong_device: 'The settings reached a different beacon. Press Sync again and pick the same name.',
  stale_nonce: 'The beacon had already moved on (it was reconnected). Press Sync again.',
  wrong_server: 'The beacon belongs to a different server. Hold its BOOT button for 10 seconds, then press Sync again.',
  bad_signature: 'The beacon did not trust the settings (signature check failed). Press Sync again.',
  decrypt_failed: 'The beacon could not unlock the settings. Press Sync again; if it keeps failing, reflash the beacon.',
  bad_values: 'The beacon refused a setting as out of range.',
  save_failed: 'The beacon could not save the settings to its memory.',
  busy: 'The beacon is still working. Press Sync again in a moment.',
  idle: 'The beacon did not receive the settings. Press Sync again.',
};

export async function confirmSync(input: { syncId: string; resultHex: string }) {
  const session = await BeaconSync.findById(input.syncId).select('+macKey').catch(() => null);
  if (!session || session.expiresAt.getTime() < Date.now()) throw new HttpError(410, 'This Sync took too long. Press Sync again.');

  let result;
  try {
    result = parseResult(Buffer.from(input.resultHex, 'hex'));
  } catch {
    throw new HttpError(400, 'The beacon sent an answer this server does not understand.');
  }
  if (result.status !== 'ok') {
    await session.deleteOne();
    throw new HttpError(422, REFUSALS[result.status] ?? `The beacon refused the settings (${result.status}).`, { reason: result.status });
  }
  const macKey = Buffer.from(session.macKey, 'hex');
  const genuine =
    resultMacValid(Buffer.from(input.resultHex, 'hex'), macKey) &&
    result.nonce.toString('hex') === session.nonce &&
    result.room === session.roomId &&
    result.keyFingerprint === session.keyFingerprint;
  if (!genuine) throw new HttpError(422, 'The answer could not be verified as coming from that beacon. Press Sync again.', { reason: 'unverified' });

  const now = new Date();
  const beacon = {
    deviceId: session.deviceId,
    publicKey: session.publicKey,
    firmware: session.firmware,
    syncedAt: now,
    clockOffsetMs: result.unixMs > 0 ? result.unixMs - now.getTime() : null,
    rtc: session.rtc,
  };
  // One beacon, one gate: a gate this beacon used to serve no longer has one.
  await Gate.updateMany(
    { 'beacon.deviceId': session.deviceId, roomId: { $ne: session.roomId } },
    { $set: { beacon: { deviceId: null, publicKey: null, firmware: '', syncedAt: null, clockOffsetMs: null, rtc: false }, keyIssuedAt: null } },
  );
  const gate = await Gate.findOneAndUpdate({ roomId: session.roomId }, { $set: { beacon, keyIssuedAt: now } }, { returnDocument: 'after' }).lean();
  await session.deleteOne();
  publish({ type: 'change', what: 'gates' });
  return {
    roomId: session.roomId,
    gate: gate?.name ?? `Room ${session.roomId}`,
    beacon: { ...beacon, name: beaconName(beacon.deviceId), syncedAt: now.toISOString() },
    keyFingerprint: session.keyFingerprint,
  };
}

/** The gate list's view of a beacon (null: none set up). */
export function gateBeaconView(b: { deviceId?: string | null; firmware?: string | null; syncedAt?: Date | null; clockOffsetMs?: number | null; rtc?: boolean | null } | null | undefined) {
  if (!b?.deviceId) return null;
  return {
    deviceId: b.deviceId,
    name: beaconName(b.deviceId),
    firmware: b.firmware ?? '',
    syncedAt: b.syncedAt?.toISOString() ?? null,
    clockOffsetMs: b.clockOffsetMs ?? null,
    rtc: Boolean(b.rtc),
  };
}
