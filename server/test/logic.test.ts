import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { resolveStatus, tally, type Rules } from '../src/lib/attendanceStatus.js';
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

const rules: Rules = { onTimeUntil: 9 * 60 + 15, absentAfter: 11 * 60, workingDays: [0, 1, 2, 3, 4, 5, 6] };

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
});
