import { instantAt } from './time.js';

// Time in the room, built from check-ins. Pure, so it is unit-tested without a database.
//
// A stay runs from the first check-in to the last time the phone heard the beacon. While the phone is inside it checks
// in again every few minutes (heartbeatS). A stay ends when:
//   - the phone reports leaving (exit), or
//   - no check-in arrives for twice the heartbeat plus a minute: the student left at the last one (phone off, app
//     stopped and walking out all look the same; staff can correct a day by hand), or
//   - for a phone that cannot repeat check-ins in the background (heartbeatS 0, iPhone): only on exit, else at the end
//     of class hours.
// A check-in soon after a stay ended (within that same gap) continues it: stepping out for a few minutes, or the phone
// missing the beacon for a moment, does not split the day.

export interface Stay {
  from: Date;
  to: Date;
  roomId: number;
  heartbeatS: number;
  closed: boolean;
}

export interface PresenceRules {
  startsAt: number; // minutes since midnight
  endsAt: number;
  minPresencePercent: number; // 0: no minimum
}

/** How long without a check-in before a stay counts as ended, for a phone that repeats every heartbeatS seconds. */
export const stayGapMs = (heartbeatS: number): number => (2 * heartbeatS + 60) * 1000;

const GAP_FOR_MERGE_MS = (s: Stay) => stayGapMs(s.heartbeatS > 0 ? s.heartbeatS : 300);

/** Adds an accepted check-in heard at `seenAt`. Returns a new, sorted list; the input is not changed. */
export function addSighting(stays: readonly Stay[], seenAt: Date, roomId: number, heartbeatS: number): Stay[] {
  const list = stays.map((s) => ({ ...s }));
  list.push({ from: seenAt, to: seenAt, roomId, heartbeatS, closed: false });
  list.sort((a, b) => a.from.getTime() - b.from.getTime());
  const merged: Stay[] = [];
  for (const s of list) {
    const last = merged.at(-1);
    if (last && s.from.getTime() - last.to.getTime() <= GAP_FOR_MERGE_MS(last)) {
      const later = s.to.getTime() >= last.to.getTime();
      last.to = later ? s.to : last.to;
      if (later) {
        last.roomId = s.roomId;
        last.heartbeatS = s.heartbeatS;
        last.closed = s.closed;
      }
    } else {
      merged.push(s);
    }
  }
  return merged;
}

/**
 * The phone left: it last heard the beacon at `lastHeard`. Ends the latest stay there. Ignored when there is no stay or
 * a later check-in already continued it (an exit that arrived late).
 *
 * An exit carries no beacon code, so it may not add time in the room: the end moves past the last check-in by at most
 * one interval between check-ins (heard after it, but the next check-in was not due yet). A phone that cannot repeat
 * check-ins (heartbeatS 0) already counts as in the room until it leaves, so its exit only shortens the stay.
 */
export function closeLatest(stays: readonly Stay[], lastHeard: Date, now: Date): { stays: Stay[]; closed: Stay | null } {
  const list = stays.map((s) => ({ ...s }));
  const latest = list.at(-1);
  if (!latest || lastHeard.getTime() < latest.to.getTime() - 1000) return { stays: list, closed: null };
  const cap = latest.heartbeatS > 0 ? latest.to.getTime() + latest.heartbeatS * 1000 : now.getTime();
  const at = Math.min(lastHeard.getTime(), now.getTime(), cap);
  latest.to = new Date(Math.max(latest.to.getTime(), at));
  latest.closed = true;
  return { stays: list, closed: latest };
}

/** Where a stay ends as of `now`, and whether the student is still in the room. */
export function stayEnd(stay: Stay, now: Date): { end: Date; ongoing: boolean } {
  if (stay.closed) return { end: stay.to, ongoing: false };
  if (stay.heartbeatS > 0 && now.getTime() - stay.to.getTime() > stayGapMs(stay.heartbeatS)) {
    return { end: stay.to, ongoing: false };
  }
  return { end: new Date(Math.max(now.getTime(), stay.to.getTime())), ongoing: true };
}

export interface Presence {
  /** Minutes in the room within class hours, up to now. */
  minutes: number;
  /** Minutes needed for a full day (minPresencePercent of class hours). 0: no minimum. */
  requiredMinutes: number;
  /** The student is in the room now (only meaningful for today). */
  inRoom: boolean;
  /** When the latest stay ended, if it has. */
  leftAt: Date | null;
  /** Room of the latest stay. */
  roomId: number | null;
  /** The minimum can still be met: time so far plus all the class time left. */
  reachable: boolean;
}

export function presenceFor(stays: readonly Stay[], day: string, now: Date, rules: PresenceRules): Presence {
  const classStart = instantAt(day, rules.startsAt).getTime();
  const classEnd = instantAt(day, rules.endsAt).getTime();
  const nowMs = now.getTime();
  let ms = 0;
  let inRoom = false;
  let leftAt: Date | null = null;
  for (const [i, stay] of stays.entries()) {
    const { end, ongoing } = stayEnd(stay, now);
    const from = Math.max(stay.from.getTime(), classStart);
    const to = Math.min(end.getTime(), classEnd, nowMs);
    if (to > from) ms += to - from;
    if (i === stays.length - 1) {
      inRoom = ongoing && nowMs < classEnd + 6 * 3600_000; // an iPhone stay left open overnight is not "in the room"
      leftAt = ongoing ? null : end;
    }
  }
  const classMinutes = Math.max(0, (classEnd - classStart) / 60_000);
  const requiredMinutes = rules.minPresencePercent > 0 ? Math.ceil((classMinutes * rules.minPresencePercent) / 100) : 0;
  const minutes = Math.floor(ms / 60_000);
  const leftInClass = Math.max(0, (classEnd - Math.max(nowMs, classStart)) / 60_000);
  return {
    minutes,
    requiredMinutes,
    inRoom,
    leftAt,
    roomId: stays.at(-1)?.roomId ?? null,
    reachable: requiredMinutes === 0 || minutes + leftInClass >= requiredMinutes,
  };
}

/** Presence for a day record, or null for a day recorded before stays existed. */
export function recordPresence(
  record: { stays?: readonly Stay[] | null } | null | undefined,
  day: string,
  now: Date,
  rules: PresenceRules,
): Presence | null {
  return Array.isArray(record?.stays) ? presenceFor(record.stays, day, now, rules) : null;
}

/** Plain copies of stored stays (Mongoose subdocuments do not spread into plain objects). */
export function plainStays(stays: ReadonlyArray<{ from: Date; to: Date; roomId: number; heartbeatS?: number | null; closed?: boolean | null }> | null | undefined): Stay[] {
  return (stays ?? []).map((s) => ({ from: s.from, to: s.to, roomId: s.roomId, heartbeatS: s.heartbeatS ?? 0, closed: Boolean(s.closed) }));
}
