import { config } from '../config.js';
import { resolveStatus } from '../lib/attendanceStatus.js';
import { verifyCode } from '../lib/rotatingCode.js';
import { dateKey, formatHHMM, minutesOfDay } from '../lib/time.js';
import { Attendance, Checkin, Gate, Student } from '../models/index.js';
import { publish } from './events.js';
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
}

export interface CheckinOutcome {
  httpStatus: number;
  message: string;
  data: Record<string, unknown>;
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
  const observedAt = input.observed_at ? new Date(input.observed_at) : null;

  const store = async (accepted: boolean, reason: string, slotOffset: number | null = null) => {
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
      observedAt: observedAt && !Number.isNaN(observedAt.getTime()) ? observedAt : null,
      receivedAt: now,
      accepted,
      reason,
      slotOffset,
      simulated: opts.simulated ?? false,
    });
    return doc;
  };

  const announce = (id: string, accepted: boolean, reason: string, firstToday = false, status: string | null = null) =>
    publish({
      type: 'checkin',
      id,
      at: now.toISOString(),
      accepted,
      reason,
      simulated: opts.simulated ?? false,
      firstToday,
      status,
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

  // 3. Does the rotating code match this room's key right now (±30 s)?
  const verdict = verifyCode(gate.keyHex, gate.roomId, input.code, now.getTime() / 1000);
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
      data: { accepted: false, reason: 'invalid_code', checkin_id: doc.id, server_time: now.toISOString(), failures_remaining: remaining },
    };
  }

  // 4. Accepted: record it and mark the day.
  await student.save();
  const doc = await store(true, 'ok', verdict.offset);
  gate.lastCheckinAt = now;
  await gate.save();

  const day = dateKey(now);
  const record = await Attendance.findOneAndUpdate(
    { studentId, date: day },
    { $min: { firstSeenAt: now }, $max: { lastSeenAt: now }, $inc: { checkinCount: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  const firstToday = record.checkinCount === 1;
  if (record.firstRoomId == null) {
    record.firstRoomId = gate.roomId;
    await record.save();
  }
  const { status } = resolveStatus(record, day, now, await getRules());
  announce(doc.id, true, 'ok', firstToday, status);

  const statusWord = status === 'late' ? 'late' : status === 'present' ? 'present' : status;
  const firstSeen = record.firstSeenAt ?? now;
  return {
    httpStatus: 200,
    message: firstToday
      ? `Welcome, ${student.name.split(' ')[0]}! Marked ${statusWord} at ${timeText(firstSeen)} (${gate.name}).`
      : `Already marked ${statusWord} today at ${timeText(firstSeen)}.`,
    data: {
      accepted: true,
      reason: 'ok',
      checkin_id: doc.id,
      server_time: now.toISOString(),
      room: { id: gate.roomId, name: gate.name },
      attendance: { date: day, status, first_seen_at: firstSeen.toISOString() },
    },
  };
}
