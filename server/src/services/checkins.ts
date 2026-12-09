import { config } from '../config.js';
import { olderThan } from '../lib/appVersion.js';
import { resolveStatus } from '../lib/attendanceStatus.js';
import { addSighting, closeLatest, plainStays, recordPresence, type Stay } from '../lib/presence.js';
import { SLOT_SECONDS, findSlot, slotFor, verifyCode } from '../lib/rotatingCode.js';
import { dateKey, formatHHMM, minutesOfDay } from '../lib/time.js';
import { Attendance, Checkin, Exit, Gate, Student } from '../models/index.js';
import { publish } from './events.js';
import { replyPolicy } from './policy.js';
import { getRules } from './settings.js';

// The phone's check-in body (app/modules/ims-beacon, docs/04 §4).
export interface CheckinInput {
  room: number;
  code: number;
  rssi?: number | null;
  observed_at?: string | null;
  trigger?: string;
  platform?: string;
  os_version?: string;
  device_model?: string;
  app_version?: string;
  /** The phone could not send this when it heard the beacon (no network) and is sending it now. */
  delayed?: boolean;
  /** The phone checks in again this often while in the room (seconds). 0 or missing: it cannot (iPhone in the background). */
  heartbeat_s?: number;
}

export interface CheckinOutcome {
  httpStatus: number;
  message: string;
  data: Record<string, unknown>;
}

/** How far either side of the phone's own time a delayed code may match: phone clocks can be a little off. */
const LATE_SLOTS_EACH_SIDE = 4; // 4 x 30 s = 2 minutes

type LateVerdict = { kind: 'match'; seenAt: Date; offset: number } | { kind: 'no_match' } | { kind: 'too_late' };

/**
 * A delayed check-in is checked only against the slots around the time the phone says it heard the code, and only
 * within the late window. Too old: refused without looking at the code at all, so marking guesses as "delayed"
 * can never get round the wrong-code lockout.
 */
function verifyLate(keyHex: string, roomId: number, code: number, observedAt: Date, now: Date): LateVerdict {
  // Older than the window by the phone's own clock: too late. Otherwise the code may match up to 2 minutes either
  // side of that time (phone clocks drift), never later than the next slot: at most window + 2 minutes old in all.
  if (now.getTime() - observedAt.getTime() > config.lateCheckinMinutes * 60_000) return { kind: 'too_late' };
  const heard = slotFor(observedAt.getTime() / 1000);
  const nowSlot = slotFor(now.getTime() / 1000);
  const from = heard - LATE_SLOTS_EACH_SIDE;
  const to = Math.min(heard + LATE_SLOTS_EACH_SIDE, nowSlot + 1);
  const slot = from <= to ? findSlot(keyHex, roomId, code, from, to, heard) : null;
  if (slot === null) return { kind: 'no_match' };
  // When it was heard: the phone's time if it lies inside the matching slot, else that slot's start. Never later than now.
  const start = slot * SLOT_SECONDS * 1000;
  const seenMs = Math.min(now.getTime(), Math.max(start, Math.min(observedAt.getTime(), start + SLOT_SECONDS * 1000 - 1)));
  return { kind: 'match', seenAt: new Date(seenMs), offset: slot - nowSlot };
}

const timeText = (d: Date) => {
  const m = minutesOfDay(d);
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${formatHHMM(m).slice(3)} ${h < 12 ? 'am' : 'pm'}`;
};

export async function processCheckin(
  studentId: string,
  input: CheckinInput,
  opts: { simulated?: boolean; now?: Date } = {},
): Promise<CheckinOutcome> {
  const now = opts.now ?? new Date();
  const student = await Student.findOne({ studentId, active: true });
  if (!student) return { httpStatus: 401, message: 'Unknown or inactive student', data: { accepted: false, reason: 'unauthorized' } };

  const gate = await Gate.findOne({ roomId: input.room }).select('+keyHex');
  const parsedObservedAt = input.observed_at ? new Date(input.observed_at) : null;
  const observedAt = parsedObservedAt && !Number.isNaN(parsedObservedAt.getTime()) ? parsedObservedAt : null;
  // Only phones that say so, with the time they heard the beacon, and only while late check-ins are switched on.
  const delayed = Boolean(input.delayed && observedAt && config.lateCheckinMinutes > 0 && !opts.simulated);

  const store = async (accepted: boolean, reason: string, slotOffset: number | null = null, delayedSeconds: number | null = null) => {
    const doc = await Checkin.create({
      studentId,
      roomId: input.room,
      code: input.code,
      rssi: input.rssi ?? null,
      trigger: input.trigger ?? '',
      platform: input.platform ?? '',
      osVersion: input.os_version ?? '',
      deviceModel: input.device_model ?? '',
      appVersion: input.app_version ?? '',
      observedAt,
      receivedAt: now,
      accepted,
      reason,
      slotOffset,
      delayedSeconds,
      simulated: opts.simulated ?? false,
    });
    return doc;
  };

  const announce = (id: string, accepted: boolean, reason: string, firstToday = false, status: string | null = null, delayedSeconds: number | null = null) =>
    publish({
      type: 'checkin',
      id,
      at: now.toISOString(),
      accepted,
      reason,
      simulated: opts.simulated ?? false,
      firstToday,
      status,
      delayedSeconds,
      student: { studentId, name: student.name, program: student.program ?? '' },
      gate: gate ? { roomId: gate.roomId, name: gate.name } : { roomId: input.room, name: `Room ${input.room}` },
    });

  // Remember the phone for the student profile (not used for identity in the POC).
  if (input.platform && !opts.simulated) {
    student.lastDevice = {
      platform: input.platform,
      model: input.device_model ?? '',
      osVersion: input.os_version ?? '',
      appVersion: input.app_version ?? '',
      seenAt: now,
    };
  }

  // 0. An app too old for the current rules (it judged the signal on single readings)?
  if (!opts.simulated && input.app_version && olderThan(input.app_version, config.minAppVersion)) {
    await student.save();
    const doc = await store(false, 'update_app');
    announce(doc.id, false, 'update_app');
    return {
      httpStatus: 426,
      message: `Update the IMS Attendance app to version ${config.minAppVersion} or newer: this version (${input.app_version}) can no longer check in.`,
      data: { accepted: false, reason: 'update_app', checkin_id: doc.id, min_version: config.minAppVersion },
    };
  }

  // 1. Locked out after too many wrong codes?
  if (student.lockedUntil && student.lockedUntil > now) {
    await student.save();
    const doc = await store(false, 'locked');
    announce(doc.id, false, 'locked');
    return {
      httpStatus: 429,
      message: 'Too many wrong codes. Try again later.',
      data: { accepted: false, reason: 'locked', checkin_id: doc.id, locked_until: student.lockedUntil.toISOString() },
    };
  }

  // 2. Known, active beacon?
  if (!gate || !gate.active) {
    await student.save();
    const reason = gate ? 'room_inactive' : 'unknown_room';
    const doc = await store(false, reason);
    announce(doc.id, false, reason);
    return {
      httpStatus: 200,
      message: gate ? 'This beacon is switched off' : 'This beacon is not registered',
      data: { accepted: false, reason, checkin_id: doc.id, server_time: now.toISOString() },
    };
  }

  // 3. Close enough? Too weak a signal means the corridor or the next room. Not a wrong code: never counts towards the
  //    lockout. Phones learn the limit from this reply and stop sending weaker readings.
  const policy = replyPolicy(gate);
  if (gate.minRssi != null && !opts.simulated && (input.rssi == null || input.rssi < gate.minRssi)) {
    await student.save();
    const doc = await store(false, 'weak_signal');
    announce(doc.id, false, 'weak_signal');
    return {
      httpStatus: 200,
      message: `The beacon signal is too weak here (${input.rssi ?? '?'} dBm, ${gate.name} needs ${gate.minRssi} or stronger). Go inside the room.`,
      data: { accepted: false, reason: 'weak_signal', checkin_id: doc.id, server_time: now.toISOString(), policy },
    };
  }

  // 4. Does the rotating code match this room's key right now (±30 s)? A delayed check-in: at the time the
  //    phone heard it, within the late window (config.lateCheckinMinutes).
  let seenAt = now;
  let delayedSeconds: number | null = null;
  let verdict: { ok: true; offset: number } | { ok: false };
  if (delayed) {
    const late = verifyLate(gate.keyHex, gate.roomId, input.code, observedAt!, now);
    if (late.kind === 'too_late') {
      await student.save();
      const doc = await store(false, 'too_late');
      announce(doc.id, false, 'too_late');
      return {
        httpStatus: 200,
        message: `This check-in waited on the phone for more than ${config.lateCheckinMinutes} minutes, so it can no longer be accepted. Walk past the beacon again.`,
        data: { accepted: false, reason: 'too_late', checkin_id: doc.id, server_time: now.toISOString(), policy },
      };
    }
    if (late.kind === 'match') {
      seenAt = late.seenAt;
      delayedSeconds = Math.max(0, Math.round((now.getTime() - seenAt.getTime()) / 1000));
      verdict = { ok: true, offset: late.offset };
    } else {
      verdict = { ok: false };
    }
  } else {
    verdict = verifyCode(gate.keyHex, gate.roomId, input.code, now.getTime() / 1000);
  }
  if (!verdict.ok) {
    const windowExpired = !student.failWindowStart || now.getTime() - student.failWindowStart.getTime() > config.failureWindowMs;
    if (windowExpired) {
      student.failCount = 0;
      student.failWindowStart = now;
    }
    student.failCount = (student.failCount ?? 0) + 1;
    const remaining = Math.max(0, config.maxFailures - student.failCount);
    if (remaining === 0) {
      student.lockedUntil = new Date(now.getTime() + config.lockMs);
      student.failCount = 0;
      student.failWindowStart = null;
    }
    await student.save();
    const doc = await store(false, 'invalid_code');
    announce(doc.id, false, 'invalid_code');
    return {
      httpStatus: 200,
      message: 'The beacon code did not match. Stay near the beacon and try again.',
      data: { accepted: false, reason: 'invalid_code', checkin_id: doc.id, server_time: now.toISOString(), failures_remaining: remaining, policy },
    };
  }

  // 5. Accepted: record it and mark the day (of when the phone heard the beacon, for a delayed check-in).
  await student.save();
  const doc = await store(true, 'ok', verdict.offset, delayedSeconds);
  gate.lastCheckinAt = now;
  await gate.save();

  const day = dateKey(seenAt);
  const record = await Attendance.findOneAndUpdate(
    { studentId, date: day },
    { $min: { firstSeenAt: seenAt }, $max: { lastSeenAt: seenAt }, $inc: { checkinCount: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  const firstToday = record.checkinCount === 1;
  if (firstToday) await Checkin.updateOne({ _id: doc._id }, { $set: { firstOfDay: true } });
  const isArrival = record.firstSeenAt?.getTime() === seenAt.getTime();
  if (record.firstRoomId == null || (delayedSeconds !== null && isArrival)) record.firstRoomId = gate.roomId;
  if (isArrival) record.firstDelayedSeconds = delayedSeconds !== null && delayedSeconds >= 60 ? delayedSeconds : null;
  // Time in the room. A day that began before stays existed starts counting from this check-in.
  const heartbeatS = opts.simulated ? 0 : Math.max(0, Math.min(3600, Math.round(input.heartbeat_s ?? 0)));
  record.set('stays', addSighting(plainStays(record.stays), seenAt, gate.roomId, heartbeatS));
  await record.save();
  const rules = await getRules();
  const { status } = resolveStatus(record, day, now, rules, recordPresence({ stays: plainStays(record.stays) }, day, now, rules));
  announce(doc.id, true, 'ok', firstToday, status, delayedSeconds);

  const statusWord = status === 'partial' ? 'partial (not long enough in class)' : status;
  const firstSeen = record.firstSeenAt ?? seenAt;
  const lateNote = delayedSeconds !== null && delayedSeconds >= 60 ? ` Sent ${Math.round(delayedSeconds / 60)} min late: the phone had no connection.` : '';
  return {
    httpStatus: 200,
    message:
      (firstToday
        ? `Welcome, ${student.name.split(' ')[0]}! Marked ${statusWord} at ${timeText(firstSeen)} (${gate.name}).`
        : `Already marked ${statusWord} today at ${timeText(firstSeen)}.`) + lateNote,
    data: {
      accepted: true,
      reason: 'ok',
      checkin_id: doc.id,
      server_time: now.toISOString(),
      room: { id: gate.roomId, name: gate.name },
      attendance: { date: day, status, first_seen_at: firstSeen.toISOString() },
      delayed_seconds: delayedSeconds,
      policy,
    },
  };
}

// The phone left the room: it last heard the beacon at observed_at. Ends the student's current stay there, so the
// dashboard shows when they left without waiting for the missed check-ins. Needs no beacon code: it can only shorten
// the student's own time in the room.
export interface ExitInput {
  room?: number | null;
  observed_at?: string | null;
}

export type ExitOutcome = 'left' | 'already_left' | 'back_in_room' | 'not_checked_in';

export async function processExit(studentId: string, input: ExitInput, now = new Date()): Promise<CheckinOutcome> {
  const parsed = input.observed_at ? new Date(input.observed_at) : null;
  const observedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
  const lastHeard = observedAt && observedAt.getTime() <= now.getTime() + 60_000 ? observedAt : now;
  const day = dateKey(lastHeard);
  const record = await Attendance.findOne({ studentId, date: day });
  const current = record && Array.isArray(record.stays) ? plainStays(record.stays) : [];
  const latest = current.at(-1);

  let outcome: ExitOutcome;
  let ended: Stay | null = null;
  if (!record || !latest) {
    outcome = 'not_checked_in';
  } else if (latest.closed) {
    outcome = 'already_left'; // the same exit sent again (a retry), or an older one arriving late
    ended = latest;
  } else {
    const { stays, closed } = closeLatest(current, lastHeard, now);
    if (closed) {
      record.set('stays', stays);
      await record.save();
      outcome = 'left';
      ended = closed;
    } else {
      outcome = 'back_in_room';
    }
  }

  // Every exit report is kept and listed in the check-in log, also those that changed nothing: staff can see the
  // phone did tell the server.
  const student = await Student.findOne({ studentId }, { name: 1, program: 1, lastDevice: 1 }).lean();
  const roomId = ended?.roomId ?? input.room ?? null;
  const doc = await Exit.create({
    studentId,
    roomId,
    observedAt,
    receivedAt: now,
    outcome,
    leftAt: ended?.to ?? null,
    platform: student?.lastDevice?.platform ?? '',
    deviceModel: student?.lastDevice?.model ?? '',
    appVersion: student?.lastDevice?.appVersion ?? '',
  });
  let status: string | null = null;
  if (record && ended) {
    const rules = await getRules();
    status = resolveStatus(record, day, now, rules, recordPresence({ stays: plainStays(record.stays) }, day, now, rules)).status;
  }
  const gate = roomId == null ? null : await Gate.findOne({ roomId }, { roomId: 1, name: 1 }).lean();
  publish({
    type: 'exit',
    id: doc.id,
    at: now.toISOString(),
    outcome,
    leftAt: ended?.to.toISOString() ?? null,
    status,
    student: { studentId, name: student?.name ?? studentId, program: student?.program ?? '' },
    gate: roomId == null ? null : { roomId, name: gate?.name ?? `Room ${roomId}` },
  });

  const data = { closed: ended !== null, outcome, left_at: ended?.to.toISOString() ?? null, ...(status ? { attendance: { date: day, status } } : {}) };
  const message =
    outcome === 'not_checked_in' ? 'Not checked in today' : outcome === 'back_in_room' ? 'Already back in the room' : `Left at ${timeText(ended!.to)}`;
  return { httpStatus: 200, message, data };
}
