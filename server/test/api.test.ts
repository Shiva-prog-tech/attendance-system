// End-to-end API test against a real MongoDB (a separate test database).
// Needs mongod on 127.0.0.1:27017 (npm run mongo), or set MONGO_URL_TEST.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.ADMIN_EMAIL = 'staff@test.local';
process.env.ADMIN_PASSWORD = 'correct horse';
process.env.DEMO_MODE = 'true';

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { hashSecret } = await import('../src/lib/auth.js');
const { codeAt, keyFingerprint } = await import('../src/lib/rotatingCode.js');
const { dateKey } = await import('../src/lib/time.js');
const { Attendance, BeaconSync, Checkin, Exit, Gate, Session, Settings, Student } = await import('../src/models/index.js');
const { buildInfo, buildResult, fingerprint8, generateP256PrivateKey, openPackage, p256FromPrivate } = await import('../src/lib/beaconSync.js');
const { randomBytes } = await import('node:crypto');

const KEY = '3f1c9a7e5b2d4c6e8a0b1d3f5e7c9a2b4d6f8e0a1c3b5d7f9e2a4c6b8d0f1e3a'; // public test key
let base = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await mongoose.connect(process.env.MONGO_URL_TEST ?? 'mongodb://127.0.0.1:27017/ims_attendance_test', { serverSelectionTimeoutMS: 3000 });
  await Promise.all([Student.deleteMany({}), Gate.deleteMany({}), Checkin.deleteMany({}), Exit.deleteMany({}), Attendance.deleteMany({}), Session.deleteMany({}), Settings.deleteMany({}), BeaconSync.deleteMany({})]);
  await mongoose.connection.syncIndexes();
  // Cut-offs late in the day so the first check-in always counts as on time.
  // No minimum time in the room here (it depends on the time of day the tests run; test/logic.test.ts covers it).
  await Settings.create({ _id: 'rules', onTimeUntil: '23:58', absentAfter: '23:59', minPresencePercent: 0 });
  await Gate.create({ roomId: 4660, name: 'Main Gate', kind: 'gate', keyHex: KEY, keyFingerprint: keyFingerprint(KEY) });
  const today = dateKey(new Date());
  await Student.create({ studentId: 'IMS1', name: 'Priya Nair', program: 'CAT', accessCodeHash: await hashSecret('111111'), enrolledOn: today });
  await Student.create({ studentId: 'IMS2', name: 'Rohan Mehta', program: 'CAT', accessCodeHash: await hashSecret('222222'), enrolledOn: today });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await mongoose.disconnect();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Each student's own phone, unless a test says otherwise. */
const phoneOf = (id: string) => `android-id-${id.toLowerCase()}`;
/** deviceId null: an app version that sends no phone ID. */
const login = (id: string, code: string, deviceId: string | null = phoneOf(id)) =>
  post('/api/v1/beacon/test-login', { tester_id: id, access_code: code, ...(deviceId === null ? {} : { device_id: deviceId }), device_model: 'Test Phone', platform: 'android' });

async function studentToken(id: string, code: string, deviceId?: string) {
  const res = await login(id, code, deviceId);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { token: string; tester: { id: string; name: string }; policy: any } };
  return body.data;
}

const checkin = (token: string, code: number, room = 4660, rssi = -60) =>
  post('/api/v1/beacon/checkins', { user: 'ignored', room, code, rssi, trigger: 'enter', platform: 'android', heartbeat_s: 300 }, { Authorization: `Bearer ${token}` });

const currentCode = () => codeAt(KEY, 4660, Date.now() / 1000);

test('student login: wrong code is refused, right code returns a token the app understands', async () => {
  const bad = await post('/api/v1/beacon/test-login', { tester_id: 'IMS1', access_code: '000000' });
  assert.equal(bad.status, 401);
  const data = await studentToken('ims1', '111111'); // ID is case-insensitive
  assert.ok(data.token.length > 20);
  assert.deepEqual(data.tester, { id: 'IMS1', name: 'Priya Nair' });
});

test('a valid beacon code marks the student present; a repeat does not double count', async () => {
  const { token } = await studentToken('IMS1', '111111');
  const first = await checkin(token, currentCode());
  assert.equal(first.status, 200);
  const body = (await first.json()) as { success: boolean; message: string; data: Record<string, any> };
  assert.equal(body.data.accepted, true);
  assert.equal(body.data.reason, 'ok');
  assert.equal(body.data.attendance.status, 'present');
  assert.match(body.message, /Welcome, Priya! Marked present/);

  const again = (await (await checkin(token, currentCode())).json()) as { message: string; data: Record<string, any> };
  assert.equal(again.data.accepted, true);
  assert.match(again.message, /Already marked present/);
  const record = await Attendance.findOne({ studentId: 'IMS1', date: dateKey(new Date()) }).lean();
  assert.equal(record?.checkinCount, 2);
});

test('wrong codes are rejected, and the fifth locks the student out (429 + locked_until)', async () => {
  const { token } = await studentToken('IMS2', '222222');
  const wrong = (currentCode() + 7) & 0xffff;
  for (let i = 1; i <= 5; i++) {
    const res = await checkin(token, (wrong + i * 13) & 0xffff);
    const body = (await res.json()) as { data: Record<string, any> };
    assert.equal(res.status, 200);
    assert.equal(body.data.reason, 'invalid_code');
    assert.equal(body.data.failures_remaining, 5 - i);
  }
  const locked = await checkin(token, currentCode()); // even a right code is refused while locked
  assert.equal(locked.status, 429);
  const body = (await locked.json()) as { data: Record<string, any> };
  assert.equal(body.data.reason, 'locked');
  assert.ok(Date.parse(body.data.locked_until) > Date.now());
});

test('unknown beacon and missing sign-in', async () => {
  const { token } = await studentToken('IMS1', '111111');
  const unknown = (await (await checkin(token, 1, 999)).json()) as { data: Record<string, any> };
  assert.equal(unknown.data.reason, 'unknown_room');
  const anon = await post('/api/v1/beacon/checkins', { room: 4660, code: 1 });
  assert.equal(anon.status, 401);
  const malformed = await post('/api/v1/beacon/checkins', { room: 'x' }, { Authorization: `Bearer ${token}` });
  assert.equal(malformed.status, 400);
});

test('dashboard: staff sign in, see the day, and a manual mark wins over the beacon', async () => {
  assert.equal((await fetch(`${base}/api/v1/admin/day`)).status, 401);
  assert.equal((await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'nope' })).status, 401);
  const login = await post('/api/v1/admin/login', { email: 'STAFF@test.local', password: 'correct horse' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  assert.match(login.headers.get('set-cookie')!, /HttpOnly/i);

  const day = async () => ((await (await fetch(`${base}/api/v1/admin/day`, { headers: { cookie } })).json()) as { data: any }).data;
  let view = await day();
  assert.equal(view.totals.total, 2);
  assert.equal(view.totals.present, 1);
  assert.equal(view.totals.pending, 1);
  assert.equal(view.gates[0].checkinsToday, 2);
  assert.equal(view.rejectedCheckins, 7); // 5 wrong + 1 locked + 1 unknown room
  // The arrivals chart counts exactly the students who came in, and on-time arrivals sit in on-time bins.
  assert.equal(view.bins.reduce((s: number, b: { count: number }) => s + b.count, 0), view.totals.present + view.totals.late);
  assert.equal(view.bins.filter((b: { late: boolean; count: number }) => !b.late).reduce((s: number, b: { count: number }) => s + b.count, 0), view.totals.present);

  const put = (status: string | null) =>
    fetch(`${base}/api/v1/admin/attendance/IMS1/${view.date}`, { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ status, note: 'test' }) });
  assert.equal((await put('absent')).status, 200);
  view = await day();
  const priya = view.rows.find((r: any) => r.studentId === 'IMS1');
  assert.equal(priya.status, 'absent');
  assert.equal(priya.source, 'manual');
  assert.equal((await put(null)).status, 200);
  view = await day();
  assert.equal(view.rows.find((r: any) => r.studentId === 'IMS1').status, 'present');

  const csv = await (await fetch(`${base}/api/v1/admin/reports/export.csv`, { headers: { cookie } })).text();
  assert.match(csv, /IMS1,Priya Nair,CAT,present,beacon/);
});

test('a new gate keeps its key on the server: nothing returned or listed shows it', async () => {
  const login = await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const created = (await (await post('/api/v1/admin/gates', { name: 'Hall B', kind: 'classroom' }, { cookie })).json()) as { data: any };
  assert.equal(created.data.roomId, 4661);
  assert.match(created.data.keyFingerprint, /^[0-9a-f]{8}$/);
  assert.equal(created.data.keyHex, undefined);
  assert.equal(created.data.provisionCommand, undefined);
  const stored = await Gate.findOne({ roomId: 4661 }).select('+keyHex').lean();
  const list = JSON.stringify(await (await fetch(`${base}/api/v1/admin/gates`, { headers: { cookie } })).json());
  assert.ok(!list.includes(stored!.keyHex));
  assert.ok(!list.includes('keyHex'));
  assert.equal((await post('/api/v1/admin/gates/4661/new-key', {}, { cookie })).status, 404);
});

test('live events: the stream says hello first, and the same events can be fetched by number', async () => {
  const login = await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const get = async (path: string) => ((await (await fetch(base + path, { headers: { cookie } })).json()) as { data: any }).data;

  const ac = new AbortController();
  const stream = await fetch(`${base}/api/v1/admin/events`, { headers: { cookie }, signal: ac.signal });
  const first = new TextDecoder().decode((await stream.body!.getReader().read()).value);
  ac.abort();
  assert.match(first, /event: hello\ndata: \{"type":"hello"\}/);

  const start = await get('/api/v1/admin/events/since?after=-1');
  assert.deepEqual(start.events, []);
  assert.equal(start.missed, false);
  await post('/api/v1/admin/gates', { name: 'Hall C', kind: 'classroom' }, { cookie });
  const next = await get(`/api/v1/admin/events/since?after=${start.seq}&boot=${start.boot}`);
  assert.equal(next.seq, start.seq + 1);
  assert.deepEqual(next.events, [{ type: 'change', what: 'gates' }]);
  assert.equal(next.missed, false);
  // Another server run (different boot) or a number ahead of the server's: reload everything.
  assert.equal((await get(`/api/v1/admin/events/since?after=${next.seq}&boot=other`)).missed, true);
  assert.equal((await get(`/api/v1/admin/events/since?after=${next.seq + 5}&boot=${start.boot}`)).missed, true);
  assert.equal((await fetch(`${base}/api/v1/admin/events/since?after=-1`)).status, 401);
});

// --- Bluetooth Sync, with a beacon simulated in JavaScript (same checks as the firmware) ---------------------
class FakeBeacon {
  readonly privateKey = generateP256PrivateKey();
  readonly publicKey = p256FromPrivate(this.privateKey).publicKey;
  nonce = randomBytes(16);
  claimed: Buffer | null = null;
  settings: { room: number; keyHex: string; unixMs: number; uuid: string; txPower: number; measured: number } | null = null;
  constructor(readonly deviceId: string) {}
  /** A new Bluetooth connection: the real beacon makes a new nonce. */
  connect() {
    this.nonce = randomBytes(16);
  }
  info(): string {
    const s = this.settings;
    return buildInfo({
      deviceId: this.deviceId,
      state: s ? 'advertising' : 'needs-sync',
      flags: { hasRoom: !!s, hasKey: !!s, clockValid: !!s, claimed: !!this.claimed },
      clockSource: s ? 'sync' : 'none',
      room: s?.room ?? 0,
      keyFingerprint: s ? keyFingerprint(s.keyHex) : null,
      unixMs: s ? Date.now() : 0,
      nonce: this.nonce,
      publicKey: this.publicKey,
      serverKeyFingerprint: this.claimed ? fingerprint8(this.claimed) : null,
      uptimeSeconds: 10,
      txPower: -6,
      measured: -59,
      firmware: '0.2.0',
    }).toString('hex');
  }
  apply(pkgHex: string): string {
    const nonce = this.nonce;
    const got = openPackage(Buffer.from(pkgHex, 'hex'), { deviceId: this.deviceId, privateKey: this.privateKey, nonce, claimedServerKey: this.claimed });
    this.nonce = randomBytes(16);
    if (got.status !== 'ok') return buildResult({ status: got.status, nonce, room: 0, keyFingerprint: null, unixMs: Date.now(), macKey: null }).toString('hex');
    this.settings = got.opened!.settings;
    this.claimed ??= got.opened!.serverPublicKey;
    return buildResult({ status: 'ok', nonce, room: this.settings.room, keyFingerprint: keyFingerprint(this.settings.keyHex), unixMs: Date.now(), macKey: got.opened!.macKey }).toString('hex');
  }
}

async function staffCookie() {
  const login = await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' });
  return login.headers.get('set-cookie')!.split(';')[0]!;
}

async function syncCall(cookie: string, path: 'prepare' | 'confirm', body: unknown) {
  const res = await post(`/api/v1/admin/beacons/${path}`, body, { cookie });
  return { status: res.status, body: (await res.json()) as { message: string; data: any } };
}

const gateRow = async (cookie: string, roomId: number) =>
  ((await (await fetch(`${base}/api/v1/admin/gates`, { headers: { cookie } })).json()) as { data: any[] }).data.find((g) => g.roomId === roomId);

const beaconA = new FakeBeacon('A1B2C3D4E5F6');

test('Bluetooth Sync: a new beacon gets the gate key without anyone seeing it, and phones are then accepted', async () => {
  const cookie = await staffCookie();
  const prep = await syncCall(cookie, 'prepare', { roomId: 4660, info: beaconA.info() });
  assert.equal(prep.status, 200, prep.body.message);
  assert.equal(prep.body.data.beacon.name, 'IMS-E5F6');
  assert.equal(prep.body.data.beacon.claimed, false);
  assert.equal(prep.body.data.package.length, 305 * 2);
  assert.ok(!JSON.stringify(prep.body).includes(KEY), 'the room key must not travel in clear');

  const done = await syncCall(cookie, 'confirm', { syncId: prep.body.data.syncId, result: beaconA.apply(prep.body.data.package) });
  assert.equal(done.status, 200, done.body.message);
  assert.equal(done.body.message, 'IMS-E5F6 is set up for Main Gate');
  assert.equal(beaconA.settings!.keyHex, KEY);
  assert.equal(beaconA.settings!.room, 4660);
  assert.equal(beaconA.settings!.uuid, '5E14B56C-C1CC-4E39-AD27-7569A20C3348');
  assert.ok(Math.abs(beaconA.settings!.unixMs - Date.now()) < 5000);

  const row = await gateRow(cookie, 4660);
  assert.equal(row.keyIssued, true);
  assert.equal(row.beacon.name, 'IMS-E5F6');
  assert.equal(row.beacon.firmware, '0.2.0');
  assert.ok(Math.abs(row.beacon.clockOffsetMs) < 5000);

  // A phone that hears this beacon's code is accepted.
  const { token } = await studentToken('IMS1', '111111');
  const res = (await (await checkin(token, codeAt(beaconA.settings!.keyHex, 4660, Date.now() / 1000))).json()) as { data: Record<string, any> };
  assert.equal(res.data.accepted, true);

  // Syncing again later (clock refresh) needs no confirmation: same beacon, same gate, now claimed.
  beaconA.connect();
  const again = await syncCall(cookie, 'prepare', { roomId: 4660, info: beaconA.info() });
  assert.equal(again.status, 200, again.body.message);
  assert.equal(again.body.data.beacon.claimed, true);
  assert.equal((await syncCall(cookie, 'confirm', { syncId: again.body.data.syncId, result: beaconA.apply(again.body.data.package) })).status, 200);
});

test('Bluetooth Sync: moving or replacing a beacon needs confirmation; another server, replays and forged answers are refused', async () => {
  const cookie = await staffCookie();

  // Beacon A serves Main Gate: syncing it to Hall B must be confirmed, then Main Gate has no beacon.
  beaconA.connect();
  const move = await syncCall(cookie, 'prepare', { roomId: 4661, info: beaconA.info() });
  assert.equal(move.status, 409);
  assert.equal(move.body.data.reason, 'beacon_in_use');
  assert.equal(move.body.data.otherGate.name, 'Main Gate');
  const moved = await syncCall(cookie, 'prepare', { roomId: 4661, info: beaconA.info(), confirm: true });
  assert.equal(moved.status, 200);
  assert.equal((await syncCall(cookie, 'confirm', { syncId: moved.body.data.syncId, result: beaconA.apply(moved.body.data.package) })).status, 200);
  assert.equal((await gateRow(cookie, 4660)).beacon, null);
  assert.equal((await gateRow(cookie, 4660)).keyIssued, false);
  assert.equal((await gateRow(cookie, 4661)).beacon.name, 'IMS-E5F6');
  assert.equal(beaconA.settings!.room, 4661);

  // A second beacon for Hall B must be confirmed as a replacement.
  const beaconB = new FakeBeacon('0011223344AA');
  const replace = await syncCall(cookie, 'prepare', { roomId: 4661, info: beaconB.info() });
  assert.equal(replace.status, 409);
  assert.equal(replace.body.data.reason, 'gate_has_beacon');
  assert.equal(replace.body.data.currentBeacon, 'IMS-E5F6');

  // A beacon that trusts another server is refused before anything is sent.
  const foreign = new FakeBeacon('0011223344BB');
  foreign.claimed = p256FromPrivate(generateP256PrivateKey()).publicKey;
  const refused = await syncCall(cookie, 'prepare', { roomId: 4660, info: foreign.info() });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.data.reason, 'other_server');
  assert.match(refused.body.message, /BOOT button for 10 seconds/);

  // A package made for an earlier connection: the beacon says stale_nonce, the server reports it.
  beaconA.connect();
  const old = await syncCall(cookie, 'prepare', { roomId: 4661, info: beaconA.info() });
  beaconA.connect();
  const stale = await syncCall(cookie, 'confirm', { syncId: old.body.data.syncId, result: beaconA.apply(old.body.data.package) });
  assert.equal(stale.status, 422);
  assert.equal(stale.body.data.reason, 'stale_nonce');

  // An answer whose MAC does not match is not believed.
  beaconA.connect();
  const p = await syncCall(cookie, 'prepare', { roomId: 4661, info: beaconA.info() });
  const result = Buffer.from(beaconA.apply(p.body.data.package), 'hex');
  result[63]! ^= 1;
  const forged = await syncCall(cookie, 'confirm', { syncId: p.body.data.syncId, result: result.toString('hex') });
  assert.equal(forged.status, 422);
  assert.equal(forged.body.data.reason, 'unverified');

  // Not an IMS beacon, and an unknown sync.
  assert.equal((await syncCall(cookie, 'prepare', { roomId: 4661, info: 'abcd' })).status, 400);
  assert.equal((await syncCall(cookie, 'confirm', { syncId: '64b7f0f0f0f0f0f0f0f0f0f0', result: '00'.repeat(64) })).status, 410);
  assert.equal((await post('/api/v1/admin/beacons/prepare', { roomId: 4661, info: beaconA.info() })).status, 401);
});

const delayedCheckin = (token: string, code: number, observedAt: Date) =>
  post(
    '/api/v1/beacon/checkins',
    { room: 4660, code, rssi: -70, trigger: 'enter', platform: 'android', observed_at: observedAt.toISOString(), delayed: true },
    { Authorization: `Bearer ${token}` },
  );

test('a check-in the phone could not send at once is accepted later, at the time it was heard; too old or wrong is refused', async () => {
  await Student.create({ studentId: 'IMS3', name: 'Asha Rao', program: 'CAT', accessCodeHash: await hashSecret('333333'), enrolledOn: dateKey(new Date()) });
  const { token } = await studentToken('IMS3', '333333');
  const heard = new Date(Date.now() - 5 * 60_000);
  const oldCode = codeAt(KEY, 4660, heard.getTime() / 1000);
  type Reply = { message: string; data: Record<string, any> };

  // Older than the 10-minute window: refused without looking at the code, and not counted as a wrong code.
  // So "delayed" with an old time cannot be used to guess codes past the lockout: even the right current code fails.
  const tooOld = new Date(Date.now() - 25 * 60_000);
  const late = (await (await delayedCheckin(token, codeAt(KEY, 4660, tooOld.getTime() / 1000), tooOld)).json()) as Reply;
  assert.equal(late.data.reason, 'too_late');
  const sneaky = (await (await delayedCheckin(token, currentCode(), tooOld)).json()) as Reply;
  assert.equal(sneaky.data.reason, 'too_late');
  // Just past 10 minutes by the phone's clock: too late, not a wrong code.
  const justOver = new Date(Date.now() - 10 * 60_000 - 20_000);
  const over = (await (await delayedCheckin(token, codeAt(KEY, 4660, justOver.getTime() / 1000), justOver)).json()) as Reply;
  assert.equal(over.data.reason, 'too_late');
  assert.equal((await Student.findOne({ studentId: 'IMS3' }).lean())!.failCount ?? 0, 0);

  // Within the window: accepted, and the arrival time is when the phone heard the beacon, not when it got through.
  const ok = (await (await delayedCheckin(token, oldCode, heard)).json()) as Reply;
  assert.equal(ok.data.accepted, true);
  assert.ok(ok.data.delayed_seconds >= 295 && ok.data.delayed_seconds <= 310, String(ok.data.delayed_seconds));
  assert.match(ok.message, /Welcome, Asha!.*Sent 5 min late/);
  const record = await Attendance.findOne({ studentId: 'IMS3', date: dateKey(heard) }).lean();
  assert.ok(Math.abs(record!.firstSeenAt!.getTime() - heard.getTime()) < 1000);

  // A wrong code marked delayed, within the window: refused and counted like any wrong code.
  const near = Array.from({ length: 9 }, (_, i) => codeAt(KEY, 4660, heard.getTime() / 1000 + (i - 4) * 30));
  let wrongCode = (oldCode + 1) & 0xffff;
  while (near.includes(wrongCode)) wrongCode = (wrongCode + 1) & 0xffff;
  const wrong = (await (await delayedCheckin(token, wrongCode, heard)).json()) as Reply;
  assert.equal(wrong.data.reason, 'invalid_code');
  assert.equal(wrong.data.failures_remaining, 4);

  // Without "delayed", the same old code is simply wrong: normal check-ins stay within about a minute.
  const plain = (await (await checkin(token, oldCode)).json()) as Reply;
  assert.equal(plain.data.reason, 'invalid_code');
});

test('check-in log: every check-in of the day, newest first, with names; arrivals and late ones marked', async () => {
  assert.equal((await fetch(`${base}/api/v1/admin/checkins`)).status, 401);
  const login = await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const get = async (query: string) => {
    const res = await fetch(`${base}/api/v1/admin/checkins${query}`, { headers: { cookie } });
    return { status: res.status, data: ((await res.json()) as { data: any }).data };
  };
  const { status, data: log } = await get('?limit=500');
  assert.equal(status, 200);
  assert.equal(log.items.length, await Checkin.countDocuments({}));
  assert.equal(log.total, log.items.length);
  assert.equal(log.accepted + log.refused, log.total);
  assert.equal(log.hasMore, false);
  const times = log.items.map((i: { at: string }) => Date.parse(i.at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));

  // Priya's first accepted check-in is her arrival; her repeats are not.
  const priya = log.items.filter((i: any) => i.studentId === 'IMS1' && i.accepted);
  assert.ok(priya.length >= 2);
  assert.equal(priya.at(-1).firstOfDay, true);
  assert.equal(priya.at(-1).name, 'Priya Nair');
  assert.equal(priya.at(-1).gate, 'Main Gate');
  assert.ok(priya.slice(0, -1).every((i: any) => !i.firstOfDay));
  // Asha's late check-in carries its delay; the refused ones are listed with their reason.
  const asha = log.items.find((i: any) => i.studentId === 'IMS3' && i.accepted);
  assert.ok(asha.delayedSeconds >= 295);
  assert.equal(asha.firstOfDay, true);
  assert.ok(log.items.some((i: any) => i.studentId === 'IMS3' && i.reason === 'too_late'));

  const small = await get('?limit=2');
  assert.equal(small.data.items.length, 2);
  assert.equal(small.data.hasMore, true);
  assert.equal((await get('?date=yesterday')).status, 400);
});

test('one phone per student: another phone needs staff approval, and a phone cannot serve two students', async () => {
  const cookie = await staffCookie();
  await Student.create({ studentId: 'IMS4', name: 'Kiran Das', program: 'CAT', accessCodeHash: await hashSecret('444444'), enrolledOn: dateKey(new Date()) });
  await Student.create({ studentId: 'IMS5', name: 'Meera Iyer', program: 'CAT', accessCodeHash: await hashSecret('555555'), enrolledOn: dateKey(new Date()) });
  type Reply = { message: string; data: Record<string, any> };

  // An app without a phone ID (older version) cannot sign in.
  const old = await login('IMS4', '444444', null);
  assert.equal(old.status, 426);
  // First sign-in registers the phone, and the reply carries the detection rules.
  const first = await studentToken('IMS4', '444444');
  assert.equal(first.policy.heartbeat_seconds, 300);
  assert.ok(first.policy.rooms.some((r: any) => r.room === 4660));
  const stored = await Student.findOne({ studentId: 'IMS4' }).lean();
  assert.match(stored!.device!.id!, /^[0-9a-f]{40}$/); // a hash, not the phone's ID
  assert.ok(!JSON.stringify(stored).includes(phoneOf('IMS4')));

  // Kiran's code on a friend's phone: refused, and staff see the request.
  const friend = await login('IMS4', '444444', 'android-id-friend');
  assert.equal(friend.status, 403);
  assert.equal(((await friend.json()) as Reply).data.reason, 'device_mismatch');
  // Meera signing in on Kiran's phone (to check in for both): refused.
  const shared = await login('IMS5', '555555', phoneOf('IMS4'));
  assert.equal(shared.status, 403);
  assert.equal(((await shared.json()) as Reply).data.reason, 'device_taken');
  // Kiran's own phone still works.
  assert.equal((await checkin(first.token, currentCode())).status, 200);

  const profile = async (id: string) => ((await (await fetch(`${base}/api/v1/admin/students/${id}`, { headers: { cookie } })).json()) as { data: any }).data;
  const kiran = await profile('IMS4');
  assert.equal(kiran.student.phone.model, 'Test Phone');
  assert.equal(kiran.student.phoneRequest.takenBy, null);
  const meera = await profile('IMS5');
  assert.deepEqual(meera.student.phoneRequest.takenBy, { studentId: 'IMS4', name: 'Kiran Das' });
  const day = ((await (await fetch(`${base}/api/v1/admin/day`, { headers: { cookie } })).json()) as { data: any }).data;
  assert.deepEqual(day.phoneRequests.map((r: any) => r.studentId).sort(), ['IMS4', 'IMS5']);

  // Staff approve Kiran's new phone: the old phone's session ends, the new phone signs in.
  assert.equal((await post('/api/v1/admin/students/IMS4/phone/approve', {}, { cookie })).status, 200);
  assert.equal((await checkin(first.token, currentCode())).status, 401);
  const moved = await studentToken('IMS4', '444444', 'android-id-friend');
  assert.equal((await checkin(moved.token, currentCode())).status, 200);
  // Kiran's old phone is free now, so Meera's request can be approved, and signing in again ends the previous session.
  assert.equal((await post('/api/v1/admin/students/IMS5/phone/approve', {}, { cookie })).status, 200);
  const m1 = await studentToken('IMS5', '555555', phoneOf('IMS4'));
  const m2 = await studentToken('IMS5', '555555', phoneOf('IMS4'));
  assert.equal((await checkin(m1.token, currentCode())).status, 401);
  assert.equal((await checkin(m2.token, currentCode())).status, 200);
  // Removing the phone signs the student out; the next phone is registered.
  assert.equal((await fetch(`${base}/api/v1/admin/students/IMS5/phone`, { method: 'DELETE', headers: { cookie } })).status, 200);
  assert.equal((await checkin(m2.token, currentCode())).status, 401);
  await studentToken('IMS5', '555555', 'android-id-meera-new');
});

test('signal too weak for the room: refused without counting as a wrong code; phones get the limit', async () => {
  const cookie = await staffCookie();
  const patch = (body: unknown) => fetch(`${base}/api/v1/admin/gates/4660`, { method: 'PATCH', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await patch({ minRssi: -80 })).status, 200);
  assert.equal((await patch({ txPower: 5 })).status, 400); // not a power the beacon supports
  assert.equal((await patch({ txPower: -12 })).status, 200);
  const { token } = await studentToken('IMS5', '555555', 'android-id-meera-new');
  type Reply = { message: string; data: Record<string, any> };
  for (let i = 0; i < 6; i++) {
    const weak = (await (await checkin(token, currentCode(), 4660, -90)).json()) as Reply;
    assert.equal(weak.data.reason, 'weak_signal');
    assert.deepEqual(weak.data.policy.rooms, [{ room: 4660, min_rssi: -80 }]);
  }
  assert.equal((await Student.findOne({ studentId: 'IMS5' }).lean())!.failCount ?? 0, 0); // never locked out by this
  const ok = (await (await checkin(token, currentCode(), 4660, -75)).json()) as Reply;
  assert.equal(ok.data.accepted, true);
  const policy = ((await (await fetch(`${base}/api/v1/beacon/policy`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { data: any }).data;
  assert.deepEqual(policy.rooms.find((r: any) => r.room === 4660), { room: 4660, min_rssi: -80 });
  const gate = await gateRow(cookie, 4660);
  assert.equal(gate.minRssi, -80);
  assert.equal(gate.txPower, -12);
  assert.ok(gate.signal.count >= 1);
  assert.equal((await patch({ minRssi: null, txPower: null })).status, 200);
});

test('an app older than 0.1.5 (single readings) can no longer check in; 0.1.5 can', async () => {
  const { token } = await studentToken('IMS5', '555555', 'android-id-meera-new');
  const send = (version: string) =>
    post('/api/v1/beacon/checkins', { room: 4660, code: currentCode(), rssi: -60, platform: 'android', app_version: version, heartbeat_s: 300 }, { Authorization: `Bearer ${token}` });
  const old = await send('0.1.4');
  assert.equal(old.status, 426);
  const body = (await old.json()) as { message: string; data: Record<string, any> };
  assert.equal(body.data.reason, 'update_app');
  assert.equal(body.data.min_version, '0.1.5');
  assert.match(body.message, /0\.1\.5/);
  assert.equal((await Student.findOne({ studentId: 'IMS5' }).lean())!.failCount ?? 0, 0); // not a wrong code
  const current = await send('0.1.5');
  assert.equal(current.status, 200);
  assert.equal(((await current.json()) as { data: { accepted: boolean } }).data.accepted, true);
});

test('leaving the room: the exit ends the stay at once, and the dashboard shows who is in the room', async () => {
  const cookie = await staffCookie();
  const { token } = await studentToken('IMS4', '444444', 'android-id-friend');
  assert.equal((await checkin(token, currentCode())).status, 200);
  const day = async () => ((await (await fetch(`${base}/api/v1/admin/day`, { headers: { cookie } })).json()) as { data: any }).data;
  let row = (await day()).rows.find((r: any) => r.studentId === 'IMS4');
  assert.equal(row.presence.inRoom, true);
  assert.ok((await day()).inRoomNow >= 1);

  const leftAt = new Date(Date.now() - 1000);
  const exit = await post('/api/v1/beacon/exits', { room: 4660, observed_at: leftAt.toISOString() }, { Authorization: `Bearer ${token}` });
  const body = (await exit.json()) as { data: any };
  assert.equal(body.data.closed, true);
  row = (await day()).rows.find((r: any) => r.studentId === 'IMS4');
  assert.equal(row.presence.inRoom, false);
  assert.ok(Math.abs(Date.parse(row.presence.leftAt) - leftAt.getTime()) < 1500);
  assert.equal(row.presence.stays.at(-1).reportedExit, true);
  // A second exit changes nothing; coming back continues the stay.
  const again = ((await (await post('/api/v1/beacon/exits', { room: 4660 }, { Authorization: `Bearer ${token}` })).json()) as { data: any }).data;
  assert.equal(again.closed, true);
  assert.equal(again.outcome, 'already_left');
  assert.ok(Math.abs(Date.parse(again.left_at) - leftAt.getTime()) < 1500); // not moved by the repeat
  assert.equal((await checkin(token, currentCode())).status, 200);
  row = (await day()).rows.find((r: any) => r.studentId === 'IMS4');
  assert.equal(row.presence.inRoom, true);
  assert.equal(row.presence.stays.length, 1);
  assert.equal((await post('/api/v1/beacon/exits', {})).status, 401);

  // The check-in log lists every exit report next to the check-ins, also the one that changed nothing.
  const log = ((await (await fetch(`${base}/api/v1/admin/checkins`, { headers: { cookie } })).json()) as { data: any }).data;
  const mine = log.items.filter((i: any) => i.studentId === 'IMS4');
  assert.deepEqual(
    mine.slice(0, 4).map((i: any) => `${i.kind}:${i.reason}`), // newest first; earlier tests checked IMS4 in too
    ['checkin:ok', 'exit:already_left', 'exit:left', 'checkin:ok'],
  );
  const left = mine.find((i: any) => i.reason === 'left');
  assert.equal(left.gate, 'Main Gate');
  assert.equal(left.accepted, true);
  assert.equal(left.platform, 'android'); // the phone of the student's last check-in
  assert.ok(Math.abs(Date.parse(left.observedAt) - leftAt.getTime()) < 1500);
  assert.ok(log.exits >= 2);
  assert.equal(log.items.filter((i: any) => i.kind !== 'checkin').length, log.exits); // all fit on the first page here
});

test('check-ins that stop without an exit are listed as gone once the server stops counting the stay', async () => {
  const cookie = await staffCookie();
  const today = dateKey(new Date());
  const from = new Date(Date.now() - 40 * 60_000);
  const to = new Date(Date.now() - 20 * 60_000); // last check-in 20 min ago; gone after 2 x 5 min + 1 min
  await Student.create({ studentId: 'IMS9', name: 'Kabir Shah', program: 'CAT', accessCodeHash: await hashSecret('999999'), enrolledOn: today });
  await Attendance.create({ studentId: 'IMS9', date: today, firstSeenAt: from, lastSeenAt: to, checkinCount: 5, stays: [{ from, to, roomId: 4660, heartbeatS: 300, closed: false }] });
  try {
    const log = ((await (await fetch(`${base}/api/v1/admin/checkins`, { headers: { cookie } })).json()) as { data: any }).data;
    const gone = log.items.find((i: any) => i.studentId === 'IMS9');
    assert.equal(gone.kind, 'gone');
    assert.equal(gone.reason, 'no_checkins');
    assert.equal(Date.parse(gone.leftAt), to.getTime());
    assert.equal(Date.parse(gone.at), to.getTime() + 11 * 60_000);
    assert.equal(gone.gate, 'Main Gate');
    // An exit that arrives now cannot stretch the stay to now: one check-in interval at most.
    const { token } = await studentToken('IMS9', '999999');
    const exit = ((await (await post('/api/v1/beacon/exits', { room: 4660, observed_at: new Date().toISOString() }, { Authorization: `Bearer ${token}` })).json()) as { data: any }).data;
    assert.equal(exit.outcome, 'left');
    assert.equal(Date.parse(exit.left_at), to.getTime() + 300_000);
  } finally {
    await Attendance.deleteOne({ studentId: 'IMS9', date: today });
    await Student.deleteOne({ studentId: 'IMS9' });
  }
});

// Last: it blocks staff sign-in on this test server.
test('staff sign-in is blocked after 10 wrong passwords', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await post('/api/v1/admin/login', { email: 'staff@test.local', password: `wrong ${i}` })).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429);
  assert.equal((await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' })).status, 429);
});
