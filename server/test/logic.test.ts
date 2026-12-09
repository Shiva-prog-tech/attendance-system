import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { olderThan } from '../src/lib/appVersion.js';
import { resolveStatus, tally, type Rules } from '../src/lib/attendanceStatus.js';
import { addSighting, closeLatest, presenceFor, type Stay } from '../src/lib/presence.js';
import { buildMessage, keyFingerprint, minorForSlot, slotFor, verifyCode } from '../src/lib/rotatingCode.js';
import { addDays, dateKey, instantAt, minutesOfDay } from '../src/lib/time.js';

const vectors = JSON.parse(readFileSync(new URL('../../docs/test-vectors.json', import.meta.url), 'utf8')).vectors as Array<{
  name: string;
  room_key_hex: string;
  key_fingerprint: string;
  room_id: number;
  unix_time: number;
  slot: number;
  msg_hex: string;
  minor: number;
}>;

test('rotating code reproduces every shared vector (same as firmware and app docs)', () => {
  for (const v of vectors) {
    assert.equal(slotFor(v.unix_time), v.slot, v.name);
    assert.equal(buildMessage(v.room_id, v.slot).toString('hex'), v.msg_hex, v.name);
    assert.equal(minorForSlot(v.room_key_hex, v.room_id, v.slot), v.minor, v.name);
    assert.equal(keyFingerprint(v.room_key_hex), v.key_fingerprint, v.name);
  }
});

test('verifyCode accepts the previous, current and next slot only', () => {
  const v = vectors.find((x) => x.name.startsWith('class start'))!;
  const t0 = v.unix_time;
  assert.deepEqual(verifyCode(v.room_key_hex, v.room_id, v.minor, t0), { ok: true, offset: 0 });
  assert.deepEqual(verifyCode(v.room_key_hex, v.room_id, v.minor, t0 + 30), { ok: true, offset: -1 });
  assert.deepEqual(verifyCode(v.room_key_hex, v.room_id, v.minor, t0 + 60), { ok: false }); // replay a minute later
  assert.deepEqual(verifyCode(v.room_key_hex, v.room_id + 1, v.minor, t0), { ok: false }); // other room
});

const rules: Rules = {
  onTimeUntil: 9 * 60 + 15,
  absentAfter: 11 * 60,
  startsAt: 9 * 60,
  endsAt: 17 * 60,
  minPresencePercent: 75,
  workingDays: [0, 1, 2, 3, 4, 5, 6],
};

test('present, late, pending and absent follow the cut-offs (Asia/Kolkata)', () => {
  const day = '2026-12-07';
  const at = (h: number, m: number) => instantAt(day, h * 60 + m);
  assert.equal(minutesOfDay(at(9, 15)), 555);
  assert.equal(resolveStatus({ firstSeenAt: at(9, 15) }, day, at(12, 0), rules).status, 'present'); // cut-off is inclusive
  assert.equal(resolveStatus({ firstSeenAt: at(9, 16) }, day, at(12, 0), rules).status, 'late');
  assert.equal(resolveStatus(null, day, at(10, 59), rules).status, 'pending');
  assert.equal(resolveStatus(null, day, at(11, 0), rules).status, 'absent');
  assert.equal(resolveStatus(null, day, instantAt(addDays(day, 1), 8 * 60), rules).status, 'absent'); // past day
  assert.equal(dateKey(instantAt(day, 23 * 60 + 59)), day); // late evening is still the same local day
});

test('staff marks always win over the beacon', () => {
  const day = '2026-12-07';
  const seen = { firstSeenAt: instantAt(day, 9 * 60), manualStatus: 'absent' as const };
  assert.deepEqual(resolveStatus(seen, day, instantAt(day, 12 * 60), rules), { status: 'absent', source: 'manual' });
  assert.deepEqual(resolveStatus({ manualStatus: 'excused' }, day, instantAt(day, 12 * 60), rules), { status: 'excused', source: 'manual' });
});

test('non-class days are off, and the rate leaves out excused students', () => {
  const sunday = '2026-12-06';
  const weekdaysOnly = { ...rules, workingDays: [1, 2, 3, 4, 5, 6] };
  assert.equal(resolveStatus(null, sunday, instantAt(sunday, 12 * 60), weekdaysOnly).status, 'off');
  const t = tally(['present', 'present', 'late', 'absent', 'excused']);
  assert.equal(t.present, 2);
  assert.equal(t.rate, 3 / 4);
  assert.equal(tally([]).rate, null);
  assert.equal(tally(['present', 'partial']).rate, 1 / 2); // partial is expected but not attended
});

// --- time in the room ------------------------------------------------------------------------------------------
const day = '2026-12-07';
const at = (h: number, m: number, s = 0) => instantAt(day, h * 60 + m, s);
/** A phone in the room from..to, repeating its check-in every 5 minutes (Android). */
function heartbeats(from: Date, to: Date, everyMin = 5): Stay[] {
  let stays: Stay[] = [];
  for (let t = from.getTime(); t <= to.getTime(); t += everyMin * 60_000) stays = addSighting(stays, new Date(t), 1, 300);
  return stays;
}

test('check in and walk out: left at the last check-in, and the day ends up partial', () => {
  const stays = heartbeats(at(9, 0), at(9, 20)); // in at 9:00, last heard 9:20, then nothing
  assert.equal(stays.length, 1);
  // 9:25: still within the gap (2 x 5 min + 1 min), counted as in the room.
  assert.equal(presenceFor(stays, day, at(9, 25), rules).inRoom, true);
  // 9:32: past the gap: left at 9:20.
  const p = presenceFor(stays, day, at(9, 32), rules);
  assert.equal(p.inRoom, false);
  assert.equal(p.leftAt?.getTime(), at(9, 20).getTime());
  assert.equal(p.minutes, 20);
  assert.equal(p.requiredMinutes, 360); // 75% of 9:00-17:00
  // Morning: present (could still come back for 6 hours). Afternoon: the minimum is out of reach -> partial.
  const record = { firstSeenAt: at(9, 0) };
  assert.equal(resolveStatus(record, day, at(9, 32), rules, p).status, 'present');
  const afternoon = presenceFor(stays, day, at(15, 0), rules);
  assert.equal(afternoon.reachable, false);
  assert.equal(resolveStatus(record, day, at(15, 0), rules, afternoon).status, 'partial');
  // Staff can still mark the day by hand, and days from before stays existed are judged on the arrival only.
  assert.equal(resolveStatus({ ...record, manualStatus: 'present' }, day, at(15, 0), rules, afternoon).status, 'present');
  assert.equal(resolveStatus(record, day, at(15, 0), rules, null).status, 'present');
});

test('a full day in the room is present; stepping out briefly does not split it; a long break does', () => {
  const full = heartbeats(at(8, 55), at(17, 0));
  const p = presenceFor(full, day, at(18, 0), rules);
  assert.equal(p.minutes, 480); // counted within class hours only
  assert.equal(resolveStatus({ firstSeenAt: at(8, 55) }, day, at(18, 0), rules, p).status, 'present');

  // Out for 8 minutes (within the gap): one stay.
  let stays = heartbeats(at(9, 0), at(10, 0));
  stays = addSighting(stays, at(10, 8), 1, 300);
  assert.equal(stays.length, 1);
  // Out for an hour: two stays, the hour is not counted.
  stays = addSighting(stays, at(11, 10), 1, 300);
  assert.equal(stays.length, 2);
  assert.equal(presenceFor(stays, day, at(11, 10), rules).minutes, 68);
});

test('an exit closes the stay at once; a late exit after coming back is ignored; delayed check-ins merge in order', () => {
  let stays = heartbeats(at(9, 0), at(9, 30));
  const { stays: closed, closed: stay } = closeLatest(stays, at(9, 31, 30), at(9, 32));
  assert.equal(stay?.to.getTime(), at(9, 31, 30).getTime());
  const p = presenceFor(closed, day, at(9, 33), rules);
  assert.equal(p.inRoom, false);
  assert.equal(p.leftAt?.getTime(), at(9, 31, 30).getTime());
  // Back at 9:35 (within the gap): the same stay continues.
  const back = addSighting(closed, at(9, 35), 1, 300);
  assert.equal(back.length, 1);
  assert.equal(presenceFor(back, day, at(9, 36), rules).inRoom, true);
  // An exit from before the latest check-in (it arrived late) does not end the stay.
  assert.equal(closeLatest(back, at(9, 20), at(9, 36)).closed, null);
  // A check-in sent late (phone offline) lands in the right place.
  stays = addSighting(heartbeats(at(10, 0), at(10, 30)), at(9, 0), 1, 300);
  assert.equal(stays.length, 2);
  assert.equal(stays[0]!.from.getTime(), at(9, 0).getTime());
});

test('an exit (no beacon code) never adds more than one check-in interval to a stay', () => {
  // Last check-in 9:30, heard until 9:33 (next check-in due 9:35): the stay ends at 9:33.
  const stays = heartbeats(at(9, 0), at(9, 30));
  assert.equal(closeLatest(stays, at(9, 33), at(9, 34)).closed?.to.getTime(), at(9, 33).getTime());
  // An exit claiming 9:50 (no check-ins after 9:30): at most 9:35, not twenty more minutes in the room.
  assert.equal(closeLatest(stays, at(9, 50), at(9, 51)).closed?.to.getTime(), at(9, 35).getTime());
  // A phone that cannot repeat check-ins counts as in the room until it leaves: its exit only shortens that.
  const iphone = addSighting([], at(9, 0), 1, 0);
  assert.equal(closeLatest(iphone, at(9, 50), at(9, 51)).closed?.to.getTime(), at(9, 50).getTime());
});

test('a phone that cannot repeat check-ins (iPhone in the background) stays in until it reports leaving', () => {
  const stays = addSighting([], at(9, 0), 1, 0);
  assert.equal(presenceFor(stays, day, at(13, 0), rules).inRoom, true);
  assert.equal(presenceFor(stays, day, at(13, 0), rules).minutes, 240);
  const { stays: left } = closeLatest(stays, at(10, 0), at(10, 1));
  assert.equal(presenceFor(left, day, at(13, 0), rules).minutes, 60);
  // Next morning, a stay nobody closed counts until the end of class, and is not "in the room".
  const nextDay = instantAt('2026-12-08', 9 * 60);
  const p = presenceFor(stays, day, nextDay, rules);
  assert.equal(p.minutes, 480);
  assert.equal(p.inRoom, false);
});

test('no minimum: presence never makes a day partial', () => {
  const stays = heartbeats(at(9, 0), at(9, 10));
  const p = presenceFor(stays, day, at(18, 0), { ...rules, minPresencePercent: 0 });
  assert.equal(p.reachable, true);
  assert.equal(p.requiredMinutes, 0);
});

test('app versions: older than the minimum is refused, equal or newer is not', () => {
  assert.equal(olderThan('0.1.4', '0.1.5'), true);
  assert.equal(olderThan('0.1.5', '0.1.5'), false);
  assert.equal(olderThan('0.1.10', '0.1.5'), false); // numbers, not text
  assert.equal(olderThan('0.2', '0.1.5'), false);
  assert.equal(olderThan('1.0.0-beta', '0.1.5'), false);
  assert.equal(olderThan('0.1.5', '0.1.5.1'), true);
  assert.equal(olderThan('garbage', '0.1.5'), true);
});
