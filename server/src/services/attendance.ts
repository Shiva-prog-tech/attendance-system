import { resolveStatus, tally, type Rules, type Status } from '../lib/attendanceStatus.js';
import { recordPresence, stayEnd, type Presence, type Stay } from '../lib/presence.js';
import { addDays, dateKey, dateRange, dayBounds, formatHHMM, minutesOfDay } from '../lib/time.js';
import { Attendance, Checkin, Gate, Student } from '../models/index.js';
import { getRules, getSettings, toRules } from './settings.js';

type Lean<T> = T & { _id: unknown };
interface StudentLite {
  studentId: string;
  name: string;
  program?: string | null;
  email?: string | null;
  active?: boolean | null;
  enrolledOn: string;
}
interface AttendanceLite {
  studentId: string;
  date: string;
  firstSeenAt?: Date | null;
  lastSeenAt?: Date | null;
  firstRoomId?: number | null;
  checkinCount?: number | null;
  firstDelayedSeconds?: number | null;
  stays?: Stay[] | null;
  manualStatus?: 'present' | 'absent' | 'excused' | null;
  manualNote?: string | null;
  manualBy?: string | null;
  manualAt?: Date | null;
}

function statusFor(student: StudentLite, record: AttendanceLite | undefined, day: string, now: Date, rules: Rules) {
  const presence = recordPresence(record, day, now, rules);
  if (day < student.enrolledOn) return { status: 'off' as Status, source: 'auto' as const, presence };
  return { ...resolveStatus(record, day, now, rules, presence), presence };
}

/** Time in the room as the dashboard shows it. null: a day recorded before stays existed. */
function presenceView(presence: Presence | null, record: AttendanceLite | undefined, now: Date, names: Map<number, string>) {
  if (!presence) return null;
  return {
    minutes: presence.minutes,
    requiredMinutes: presence.requiredMinutes,
    inRoom: presence.inRoom,
    leftAt: presence.leftAt?.toISOString() ?? null,
    room: presence.roomId != null ? names.get(presence.roomId) ?? `Room ${presence.roomId}` : null,
    stays: (record?.stays ?? []).map((st) => {
      const { end, ongoing } = stayEnd(st, now);
      return { from: st.from.toISOString(), to: end.toISOString(), ongoing, roomId: st.roomId, room: names.get(st.roomId) ?? `Room ${st.roomId}`, reportedExit: Boolean(st.closed) };
    }),
  };
}

/** Things staff should look at on a day record. */
function flagsFor(record: AttendanceLite | undefined): string[] {
  const flags: string[] = [];
  if ((record?.firstDelayedSeconds ?? 0) >= 60) flags.push('offline_arrival');
  return flags;
}

export async function gateNames(): Promise<Map<number, string>> {
  const gates = await Gate.find({}, { roomId: 1, name: 1 }).lean();
  return new Map(gates.map((g) => [g.roomId, g.name]));
}

// ---------------------------------------------------------------------------
// One day: every student with their status, plus what the dashboard charts.
export async function dayView(day: string, now = new Date()) {
  const [settings, students, records, names] = await Promise.all([
    getSettings(),
    Student.find({ active: true }).sort({ name: 1 }).lean<Lean<StudentLite & { deviceRequest?: { id?: string | null; model?: string; at?: Date | null; takenBy?: string | null } }>[]>(),
    Attendance.find({ date: day }).lean<Lean<AttendanceLite>[]>(),
    gateNames(),
  ]);
  const rules = toRules(settings);
  const byStudent = new Map(records.map((r) => [r.studentId, r]));

  const rows = students.map((s) => {
    const r = byStudent.get(s.studentId);
    const { status, source, presence } = statusFor(s, r, day, now, rules);
    return {
      studentId: s.studentId,
      name: s.name,
      program: s.program ?? '',
      status,
      source,
      firstSeenAt: r?.firstSeenAt?.toISOString() ?? null,
      lastSeenAt: r?.lastSeenAt?.toISOString() ?? null,
      gate: r?.firstRoomId != null ? { roomId: r.firstRoomId, name: names.get(r.firstRoomId) ?? `Room ${r.firstRoomId}` } : null,
      checkinCount: r?.checkinCount ?? 0,
      presence: presenceView(presence, r, now, names),
      flags: flagsFor(r),
      manualNote: r?.manualNote ?? '',
      manualBy: r?.manualBy ?? '',
    };
  });
  const counted = rows.filter((r) => r.status !== 'off');
  const phoneRequests = students
    .filter((s) => s.deviceRequest?.id)
    .map((s) => ({ studentId: s.studentId, name: s.name, model: s.deviceRequest!.model ?? '', at: s.deviceRequest!.at?.toISOString() ?? null, takenBy: s.deviceRequest!.takenBy ?? null }));
  const totals = tally(counted.map((r) => r.status));

  // Arrivals over time: first check-in of each student, in 15-minute bins lined up on the on-time cut-off
  // (so no bin is half on time, half late). The window covers the morning up to the absent cut-off;
  // anyone later lands in one final "later" bin instead of stretching the chart across the whole day.
  const BIN = 15;
  const arrivals = rows.filter((r) => r.firstSeenAt).map((r) => minutesOfDay(new Date(r.firstSeenAt!)));
  const earliest = Math.min(rules.onTimeUntil - 105, ...arrivals);
  const start = Math.max(0, rules.onTimeUntil - Math.ceil((rules.onTimeUntil - Math.max(earliest, rules.onTimeUntil - 240)) / BIN) * BIN);
  const end = Math.min(24 * 60, start + Math.ceil((rules.absentAfter - start) / BIN) * BIN);
  const bins: { start: string; end: string; count: number; late: boolean; later?: boolean }[] = [];
  for (let m = start; m < end; m += BIN) {
    bins.push({ start: formatHHMM(m), end: formatHHMM(Math.min(m + BIN, 24 * 60 - 1)), count: 0, late: m >= rules.onTimeUntil });
  }
  // A bin holds arrivals after its start, up to and including its end minute: the cut-off minute itself is on time.
  const laterCount = arrivals.filter((m) => m > end).length;
  if (laterCount > 0) bins.push({ start: formatHHMM(end), end: '23:59', count: 0, late: true, later: true });
  for (const m of arrivals) {
    const i = m > end ? bins.length - 1 : Math.max(0, Math.ceil((m - start) / BIN) - 1);
    if (bins[i]) bins[i].count += 1;
  }
  const binSize = BIN;

  const recentArrivals = rows
    .filter((r) => r.firstSeenAt)
    .sort((a, b) => (b.firstSeenAt! > a.firstSeenAt! ? 1 : -1))
    .slice(0, 25);

  const { start: dayStart, end: dayEnd } = dayBounds(day);
  const hourAgo = new Date(now.getTime() - 3600_000);
  const [perGate, rejected, gates, wrongRecent] = await Promise.all([
    Checkin.aggregate<{ _id: number; count: number; last: Date }>([
      { $match: { receivedAt: { $gte: dayStart, $lt: dayEnd }, accepted: true } },
      { $group: { _id: '$roomId', count: { $sum: 1 }, last: { $max: '$receivedAt' } } },
    ]),
    Checkin.countDocuments({ receivedAt: { $gte: dayStart, $lt: dayEnd }, accepted: false }),
    Gate.find().sort({ roomId: 1 }).lean(),
    // Wrong codes from several phones in the last hour, and none right: the beacon's clock is off (power cut, no
    // clock battery) rather than one student guessing.
    Checkin.aggregate<{ _id: number; wrong: number; students: string[]; accepted: number }>([
      { $match: { receivedAt: { $gte: hourAgo }, simulated: { $ne: true }, reason: { $in: ['invalid_code', 'ok'] } } },
      {
        $group: {
          _id: '$roomId',
          wrong: { $sum: { $cond: [{ $eq: ['$reason', 'invalid_code'] }, 1, 0] } },
          accepted: { $sum: { $cond: [{ $eq: ['$reason', 'ok'] }, 1, 0] } },
          students: { $addToSet: { $cond: [{ $eq: ['$reason', 'invalid_code'] }, '$studentId', '$$REMOVE'] } },
        },
      },
    ]),
  ]);
  const gateStats = new Map(perGate.map((g) => [g._id, g]));
  const wrongStats = new Map(wrongRecent.map((g) => [g._id, g]));
  const isToday = day === dateKey(now);
  const classDay = rules.workingDays.includes(new Date(`${day}T12:00:00Z`).getUTCDay());
  const expected = counted.length > 0;
  /** Why staff should look at a gate today, or null. */
  const gateHealth = (g: (typeof gates)[number]): { problem: 'no_beacon' | 'wrong_codes' | 'silent'; message: string } | null => {
    if (!g.active) return null;
    if (!g.keyIssuedAt) return { problem: 'no_beacon', message: 'No beacon set up: Sync one on the Gates page.' };
    const w = wrongStats.get(g.roomId);
    if (isToday && w && w.wrong >= 3 && w.students.length >= 2 && w.accepted === 0) {
      return { problem: 'wrong_codes', message: `${w.students.length} phones got wrong codes in the last hour and none were accepted. The beacon's clock is probably wrong (power cut?): Sync it.` };
    }
    if (isToday && classDay && expected && minutesOfDay(now) >= rules.onTimeUntil && !gateStats.get(g.roomId)) {
      return { problem: 'silent', message: 'No check-ins yet today. Is the beacon plugged in? If it lost power, Sync it again.' };
    }
    return null;
  };

  return {
    date: day,
    today: dateKey(now),
    isToday: day === dateKey(now),
    now: now.toISOString(),
    settings,
    totals,
    bins,
    binSize,
    recentArrivals,
    rows,
    rejectedCheckins: rejected,
    phoneRequests,
    inRoomNow: isToday ? rows.filter((r) => r.presence?.inRoom).length : 0,
    gates: gates.map((g) => ({
      roomId: g.roomId,
      name: g.name,
      kind: g.kind,
      active: g.active,
      checkinsToday: gateStats.get(g.roomId)?.count ?? 0,
      lastCheckinAt: g.lastCheckinAt?.toISOString() ?? null,
      inRoomNow: isToday ? rows.filter((r) => r.presence?.inRoom && r.presence.room === (names.get(g.roomId) ?? `Room ${g.roomId}`)).length : 0,
      health: gateHealth(g),
    })),
  };
}

// ---------------------------------------------------------------------------
// One student: profile, day-by-day history and recent check-ins.
export async function studentProfile(studentId: string, days = 35, now = new Date()) {
  const student = await Student.findOne({ studentId }).lean<Lean<StudentLite> & Record<string, unknown>>();
  if (!student) return null;
  const rules = await getRules();
  const to = dateKey(now);
  const from = addDays(to, -(days - 1));
  const [records, checkins, names] = await Promise.all([
    Attendance.find({ studentId, date: { $gte: from, $lte: to } }).lean<Lean<AttendanceLite>[]>(),
    Checkin.find({ studentId }).sort({ receivedAt: -1 }).limit(30).lean(),
    gateNames(),
  ]);
  const byDay = new Map(records.map((r) => [r.date, r]));
  const history = dateRange(from, to).map((day) => {
    const r = byDay.get(day);
    const { status, source, presence } = statusFor(student, r, day, now, rules);
    return {
      date: day,
      status,
      source,
      firstSeenAt: r?.firstSeenAt?.toISOString() ?? null,
      gate: r?.firstRoomId != null ? names.get(r.firstRoomId) ?? `Room ${r.firstRoomId}` : null,
      presence: presenceView(presence, r, now, names),
      flags: flagsFor(r),
      manualNote: r?.manualNote ?? '',
    };
  });
  const counted = history.filter((h) => h.status !== 'off');
  const lastDevice = student.lastDevice as { platform?: string; model?: string; osVersion?: string; appVersion?: string; seenAt?: Date } | undefined;
  const device = student.device as { id?: string | null; platform?: string; model?: string; boundAt?: Date | null } | undefined;
  const request = student.deviceRequest as { id?: string | null; platform?: string; model?: string; at?: Date | null; takenBy?: string | null } | undefined;
  const takenByName = request?.takenBy ? (await Student.findOne({ studentId: request.takenBy }, { name: 1 }).lean())?.name ?? request.takenBy : null;
  return {
    student: {
      studentId: student.studentId,
      name: student.name,
      program: student.program ?? '',
      email: student.email ?? '',
      active: student.active !== false,
      enrolledOn: student.enrolledOn,
      lockedUntil: (student.lockedUntil as Date | null)?.toISOString?.() ?? null,
      lastDevice: lastDevice?.platform
        ? { ...lastDevice, seenAt: lastDevice.seenAt ? new Date(lastDevice.seenAt).toISOString() : null }
        : null,
      // The registered phone (never its ID) and a pending request to switch to another one.
      phone: device?.id ? { platform: device.platform ?? '', model: device.model ?? '', since: device.boundAt?.toISOString() ?? null } : null,
      phoneRequest: request?.id
        ? { platform: request.platform ?? '', model: request.model ?? '', at: request.at?.toISOString() ?? null, takenBy: request.takenBy ? { studentId: request.takenBy, name: takenByName } : null }
        : null,
    },
    stats: tally(counted.map((h) => h.status)),
    history,
    checkins: checkins.map((c) => ({
      id: String(c._id),
      at: c.receivedAt.toISOString(),
      gate: names.get(c.roomId) ?? `Room ${c.roomId}`,
      roomId: c.roomId,
      accepted: c.accepted,
      reason: c.reason,
      rssi: c.rssi,
      platform: c.platform,
      deviceModel: c.deviceModel,
      simulated: c.simulated,
      firstOfDay: c.firstOfDay ?? false,
      delayedSeconds: c.delayedSeconds ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// A date range: daily totals and per-student totals.
export async function rangeReport(from: string, to: string, now = new Date()) {
  const today = dateKey(now);
  const last = to > today ? today : to;
  const days = from <= last ? dateRange(from, last) : [];
  const rules = await getRules();
  const [students, records, names] = await Promise.all([
    Student.find({ active: true }).sort({ name: 1 }).lean<Lean<StudentLite>[]>(),
    Attendance.find({ date: { $gte: from, $lte: last } }).lean<Lean<AttendanceLite>[]>(),
    gateNames(),
  ]);
  const key = (s: string, d: string) => `${s}|${d}`;
  const byKey = new Map(records.map((r) => [key(r.studentId, r.date), r]));

  const cells = students.map((s) =>
    days.map((day) => {
      const r = byKey.get(key(s.studentId, day));
      return { day, record: r, ...statusFor(s, r, day, now, rules) };
    }),
  );

  const daily = days.map((day, i) => {
    const t = tally(cells.map((row) => row[i]!.status).filter((st) => st !== 'off'));
    return { date: day, ...t };
  });
  const perStudent = students.map((s, i) => {
    const t = tally(cells[i]!.map((c) => c.status).filter((st) => st !== 'off'));
    return { studentId: s.studentId, name: s.name, program: s.program ?? '', ...t };
  });
  const overall = tally(cells.flat().map((c) => c.status).filter((st) => st !== 'off'));

  const csvRows = students.flatMap((s, i) =>
    cells[i]!.filter((c) => c.status !== 'off').map((c) => ({
      date: c.day,
      studentId: s.studentId,
      name: s.name,
      program: s.program ?? '',
      status: c.status,
      source: c.source,
      firstSeen: c.record?.firstSeenAt ? formatHHMM(minutesOfDay(c.record.firstSeenAt)) : '',
      leftAt: c.presence?.leftAt && !c.presence.inRoom ? formatHHMM(minutesOfDay(c.presence.leftAt)) : '',
      minutesInRoom: c.presence ? c.presence.minutes : '',
      gate: c.record?.firstRoomId != null ? names.get(c.record.firstRoomId) ?? '' : '',
      note: c.record?.manualNote ?? '',
    })),
  );

  return { from, to: last, days: daily, students: perStudent, overall, csvRows };
}

export function toCsv(rows: Record<string, string | number>[]): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]!);
  const esc = (v: string | number) => {
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h] ?? '')).join(','))].join('\r\n') + '\r\n';
}
