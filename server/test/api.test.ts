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
const { Attendance, Checkin, Gate, Session, Settings, Student } = await import('../src/models/index.js');

const KEY = '3f1c9a7e5b2d4c6e8a0b1d3f5e7c9a2b4d6f8e0a1c3b5d7f9e2a4c6b8d0f1e3a'; // public test key
let base = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await mongoose.connect(process.env.MONGO_URL_TEST ?? 'mongodb://127.0.0.1:27017/ims_attendance_test', { serverSelectionTimeoutMS: 3000 });
  await Promise.all([Student.deleteMany({}), Gate.deleteMany({}), Checkin.deleteMany({}), Attendance.deleteMany({}), Session.deleteMany({}), Settings.deleteMany({})]);
  await mongoose.connection.syncIndexes();
  // Cut-offs late in the day so the first check-in always counts as on time.
  await Settings.create({ _id: 'rules', onTimeUntil: '23:58', absentAfter: '23:59' });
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

async function studentToken(id: string, code: string) {
  const res = await post('/api/v1/beacon/test-login', { tester_id: id, access_code: code });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { token: string; tester: { id: string; name: string } } };
  return body.data;
}

const checkin = (token: string, code: number, room = 4660) =>
  post('/api/v1/beacon/checkins', { user: 'ignored', room, code, rssi: -60, trigger: 'enter', platform: 'android' }, { Authorization: `Bearer ${token}` });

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

test('a new gate returns its key once; the gate list never includes keys', async () => {
  const login = await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const created = (await (await post('/api/v1/admin/gates', { name: 'Hall B', kind: 'classroom' }, { cookie })).json()) as { data: any };
  assert.equal(created.data.roomId, 4661);
  assert.match(created.data.keyHex, /^[0-9a-f]{64}$/);
  assert.match(created.data.provisionCommand, /-Room 4661 -Key [0-9a-f]{64}/);
  const list = JSON.stringify(await (await fetch(`${base}/api/v1/admin/gates`, { headers: { cookie } })).json());
  assert.ok(!list.includes(created.data.keyHex));
  assert.ok(!list.includes('keyHex'));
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

// Last: it blocks staff sign-in on this test server.
test('staff sign-in is blocked after 10 wrong passwords', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await post('/api/v1/admin/login', { email: 'staff@test.local', password: `wrong ${i}` })).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429);
  assert.equal((await post('/api/v1/admin/login', { email: 'staff@test.local', password: 'correct horse' })).status, 429);
});
