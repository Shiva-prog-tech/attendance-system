import type { Presence, PresenceRules } from './presence.js';
import { dateKey, minutesOfDay, weekdayOfKey } from './time.js';

// How a student's day is decided. Pure, so it is unit-tested without a database.
//
//   manual mark (staff)           -> that mark (present / absent / excused). Staff always win.
//   first accepted check-in       -> present if at or before the on-time cut-off, else late;
//                                    partial once the minimum time in the room can no longer be met (lib/presence.ts)
//   no check-in, day is over      -> absent  (past date, or today after the absent cut-off)
//   no check-in, day still open   -> pending ("not arrived yet")
//   not a class day               -> off

export type Status = 'present' | 'late' | 'partial' | 'absent' | 'excused' | 'pending' | 'off';
export type ManualStatus = 'present' | 'absent' | 'excused';
export type Source = 'manual' | 'beacon' | 'auto';

export interface Rules extends PresenceRules {
  onTimeUntil: number; // minutes since midnight, inclusive
  absentAfter: number; // minutes since midnight
  workingDays: number[]; // 0 = Sunday ... 6 = Saturday
}

export interface DayRecord {
  firstSeenAt?: Date | null;
  manualStatus?: ManualStatus | null;
}

export function resolveStatus(
  record: DayRecord | null | undefined,
  day: string,
  now: Date,
  rules: Rules,
  /** Time in the room; null for days recorded before stays existed (judged on the arrival only). */
  presence: Presence | null = null,
): { status: Status; source: Source } {
  if (record?.manualStatus) return { status: record.manualStatus, source: 'manual' };
  if (record?.firstSeenAt) {
    if (presence && !presence.reachable) return { status: 'partial', source: 'beacon' };
    return { status: minutesOfDay(record.firstSeenAt) <= rules.onTimeUntil ? 'present' : 'late', source: 'beacon' };
  }
  if (!rules.workingDays.includes(weekdayOfKey(day))) return { status: 'off', source: 'auto' };
  const today = dateKey(now);
  if (day < today) return { status: 'absent', source: 'auto' };
  if (day === today && minutesOfDay(now) >= rules.absentAfter) return { status: 'absent', source: 'auto' };
  return { status: 'pending', source: 'auto' };
}

export interface Tally {
  total: number;
  present: number;
  late: number;
  /** came in, but was in the room for less than the minimum */
  partial: number;
  absent: number;
  excused: number;
  pending: number;
  off: number;
  /** (present + late) / (students expected), excused not expected, partial not attended. null when nobody is expected. */
  rate: number | null;
}

export function tally(statuses: Status[]): Tally {
  const t: Tally = { total: statuses.length, present: 0, late: 0, partial: 0, absent: 0, excused: 0, pending: 0, off: 0, rate: null };
  for (const s of statuses) t[s] += 1;
  const expected = t.total - t.excused - t.off;
  t.rate = expected > 0 ? (t.present + t.late) / expected : null;
  return t;
}
