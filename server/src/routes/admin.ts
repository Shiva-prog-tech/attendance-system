// Staff dashboard API. Session in an httpOnly cookie set by POST /login.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';

import { config } from '../config.js';
import { constantTimeEquals, generateAccessCode, hashSecret, newToken, tokenHash } from '../lib/auth.js';
import { HttpError, asyncHandler, parse, readCookie, reply } from '../lib/http.js';
import { phoneAccess } from '../lib/phoneAccess.js';
import { plainStays, stayGapMs } from '../lib/presence.js';
import { VALID_TX_POWER } from '../lib/beaconSync.js';
import { generateKey, keyFingerprint } from '../lib/rotatingCode.js';
import { addDays, dateKey, dayBounds, isDateKey, parseHHMM } from '../lib/time.js';
import { Attendance, Checkin, Exit, Gate, Session, Settings, Student } from '../models/index.js';
import { dayView, gateNames, rangeReport, studentProfile, toCsv } from '../services/attendance.js';
import { confirmSync, gateBeaconView, prepareSync } from '../services/beaconSync.js';
import { eventsSince, publish, subscribe } from '../services/events.js';
import { getSettings } from '../services/settings.js';
import { simulateArrivals, simulateCheckin } from '../services/simulate.js';

export const adminRouter = Router();
const COOKIE = 'ims_admin';

declare module 'express-serve-static-core' {
  interface Request {
    admin?: string;
  }
}

// --- auth -------------------------------------------------------------------
const loginBody = z.object({ email: z.string().trim().min(1).max(120), password: z.string().min(1).max(200) });

// Cap wrong passwords for the one staff login. Counted for the whole server, not per address: behind Vercel or a
// tunnel every request comes from the same proxy.
const STAFF_WINDOW_MS = 15 * 60 * 1000;
const STAFF_MAX_FAILURES = 10;
let staffFailures = { count: 0, since: 0 };

adminRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = parse(loginBody, req.body);
    const now = Date.now();
    if (now - staffFailures.since >= STAFF_WINDOW_MS) staffFailures = { count: 0, since: now };
    if (staffFailures.count >= STAFF_MAX_FAILURES) {
      return reply(res, 429, 'Too many wrong passwords. Wait 15 minutes, or restart the server.');
    }
    const ok = constantTimeEquals(body.email.toLowerCase(), config.adminEmail) && constantTimeEquals(body.password, config.adminPassword);
    if (!ok) {
      staffFailures.count += 1;
      return reply(res, 401, 'Email or password is wrong');
    }
    staffFailures = { count: 0, since: now };
    const token = newToken();
    const expiresAt = new Date(Date.now() + config.adminSessionHours * 3600 * 1000);
    await Session.create({ tokenHash: tokenHash(token), kind: 'admin', subject: config.adminEmail, expiresAt });
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires: expiresAt, path: '/' });
    reply(res, 200, 'Signed in', { email: config.adminEmail, demoMode: config.demoMode });
  }),
);

async function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = readCookie(req, COOKIE);
    if (!token) throw new HttpError(401, 'Please sign in');
    const session = await Session.findOne({ tokenHash: tokenHash(token), kind: 'admin', expiresAt: { $gt: new Date() } }).lean();
    if (!session) throw new HttpError(401, 'Please sign in');
    req.admin = session.subject;
    next();
  } catch (err) {
    next(err);
  }
}

adminRouter.use(requireAdmin);

adminRouter.get('/me', (req, res) => reply(res, 200, 'ok', { email: req.admin, demoMode: config.demoMode }));

// What a phone needs to reach this server: the address to type into the app and, on Windows + WSL,
// whether the port forward, firewall rule and network type are in place. ?fresh=1 skips the 15 s cache.
adminRouter.get(
  '/phone-access',
  asyncHandler(async (req, res) => reply(res, 200, 'ok', await phoneAccess(config, req.query.fresh === '1'))),
);

// Getting started: how far a fresh setup has come (students, gate beacon, phone access, first real check-in).
adminRouter.get(
  '/setup',
  asyncHandler(async (req, res) => {
    const [students, gates, firstCheckin, phone] = await Promise.all([
      Student.countDocuments({ active: { $ne: false } }),
      Gate.find({ active: true }).sort({ roomId: 1 }).lean(),
      Checkin.findOne({ accepted: true, simulated: { $ne: true } }).sort({ receivedAt: 1 }).lean(),
      phoneAccess(config, req.query.fresh === '1'),
    ]);
    reply(res, 200, 'ok', {
      students,
      gates: gates.map((g) => ({ roomId: g.roomId, name: g.name, keyIssued: Boolean(g.keyIssuedAt), lastCheckinAt: g.lastCheckinAt?.toISOString() ?? null })),
      firstCheckin: firstCheckin ? { studentId: firstCheckin.studentId, roomId: firstCheckin.roomId, at: firstCheckin.receivedAt.toISOString() } : null,
      phone,
    });
  }),
);

adminRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) await Session.deleteOne({ tokenHash: tokenHash(token) });
    res.clearCookie(COOKIE, { path: '/' });
    reply(res, 200, 'Signed out');
  }),
);

// --- live stream (Server-Sent Events) ---------------------------------------
adminRouter.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  // "hello" tells the dashboard the stream really delivers; if it does not arrive, it fetches /events/since instead.
  res.write('retry: 3000\n\nevent: hello\ndata: {"type":"hello"}\n\n');
  const unsubscribe = subscribe((event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    unsubscribe();
  });
});

// The same events for dashboards whose stream is held back by a proxy: ?after=<seq>&boot=<id>, every few seconds.
adminRouter.get('/events/since', (req, res) => {
  const after = Number(req.query.after);
  reply(res, 200, 'ok', eventsSince(Number.isInteger(after) ? after : -1, String(req.query.boot ?? '')));
});

// --- day view ----------------------------------------------------------------
const dayParam = (req: Request): string => {
  const d = req.query.date;
  if (d === undefined || d === '') return dateKey(new Date());
  if (!isDateKey(d)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  return d;
};

adminRouter.get(
  '/day',
  asyncHandler(async (req, res) => reply(res, 200, 'ok', await dayView(dayParam(req)))),
);

// Every check-in of a day, newest first, refused ones included (the Today page's check-in log), with the leaving:
//   kind 'checkin': a check-in (reason ok, or why it was refused)
//   kind 'exit':    the phone said it left (reason = outcome: left | already_left | back_in_room | not_checked_in)
//   kind 'gone':    no exit arrived, but the check-ins stopped: the server counts the student gone from the last one
//                   (phone off, app stopped, no network, or walked out). Worked out from the stays, not stored.
// ?date=YYYY-MM-DD&limit=50; "Show more" asks again with a bigger limit (at most 500).
adminRouter.get(
  '/checkins',
  asyncHandler(async (req, res) => {
    const day = dayParam(req);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 50));
    const now = new Date();
    const { start, end } = dayBounds(day);
    const inDay = { receivedAt: { $gte: start, $lt: end } };
    const [checkins, total, accepted, exits, exitCount, records, names] = await Promise.all([
      Checkin.find(inDay).sort({ receivedAt: -1, _id: -1 }).limit(limit).lean(),
      Checkin.countDocuments(inDay),
      Checkin.countDocuments({ ...inDay, accepted: true }),
      Exit.find(inDay).sort({ receivedAt: -1, _id: -1 }).limit(limit).lean(),
      Exit.countDocuments(inDay),
      Attendance.find({ date: day, 'stays.0': { $exists: true } }, { studentId: 1, stays: 1 }).lean(),
      gateNames(),
    ]);
    const gone = records.flatMap((r) =>
      plainStays(r.stays)
        .filter((s) => !s.closed && s.heartbeatS > 0 && now.getTime() - s.to.getTime() > stayGapMs(s.heartbeatS))
        .map((s) => ({ studentId: r.studentId, stay: s, at: new Date(s.to.getTime() + stayGapMs(s.heartbeatS)) })),
    );
    const ids = new Set([...checkins, ...exits, ...gone].map((c) => c.studentId));
    const students = await Student.find({ studentId: { $in: [...ids] } }, { studentId: 1, name: 1, lastDevice: 1 }).lean();
    const byId = new Map(students.map((s) => [s.studentId, s]));
    const gateName = (roomId: number | null | undefined) => (roomId == null ? '' : (names.get(roomId) ?? `Room ${roomId}`));
    const noCheckin = { firstOfDay: false, delayedSeconds: null, rssi: null, trigger: '', simulated: false };

    const rows = [
      ...checkins.map((c) => ({
        kind: 'checkin' as const,
        id: String(c._id),
        at: c.receivedAt.toISOString(),
        observedAt: c.observedAt?.toISOString() ?? null,
        studentId: c.studentId,
        name: byId.get(c.studentId)?.name ?? c.studentId,
        roomId: c.roomId,
        gate: gateName(c.roomId),
        accepted: c.accepted,
        reason: c.reason,
        firstOfDay: c.firstOfDay ?? false,
        delayedSeconds: c.delayedSeconds ?? null,
        rssi: c.rssi,
        trigger: c.trigger,
        platform: c.platform,
        deviceModel: c.deviceModel,
        appVersion: c.appVersion,
        simulated: c.simulated,
        leftAt: null,
      })),
      ...exits.map((e) => ({
        ...noCheckin,
        kind: 'exit' as const,
        id: String(e._id),
        at: e.receivedAt.toISOString(),
        observedAt: e.observedAt?.toISOString() ?? null,
        studentId: e.studentId,
        name: byId.get(e.studentId)?.name ?? e.studentId,
        roomId: e.roomId ?? null,
        gate: gateName(e.roomId),
        accepted: e.outcome === 'left',
        reason: e.outcome,
        platform: e.platform,
        deviceModel: e.deviceModel,
        appVersion: e.appVersion,
        leftAt: e.leftAt?.toISOString() ?? null,
      })),
      ...gone.map(({ studentId, stay, at }) => ({
        ...noCheckin,
        kind: 'gone' as const,
        id: `gone-${studentId}-${stay.from.getTime()}`,
        at: at.toISOString(),
        observedAt: stay.to.toISOString(),
        studentId,
        name: byId.get(studentId)?.name ?? studentId,
        roomId: stay.roomId,
        gate: gateName(stay.roomId),
        accepted: false,
        reason: 'no_checkins',
        platform: byId.get(studentId)?.lastDevice?.platform ?? '',
        deviceModel: byId.get(studentId)?.lastDevice?.model ?? '',
        appVersion: byId.get(studentId)?.lastDevice?.appVersion ?? '',
        leftAt: stay.to.toISOString(),
      })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      .slice(0, limit);

    reply(res, 200, 'ok', {
      date: day,
      total,
      accepted,
      refused: total - accepted,
      exits: exitCount + gone.length,
      hasMore: total + exitCount + gone.length > rows.length,
      items: rows,
    });
  }),
);

// --- students ----------------------------------------------------------------
const studentBody = z.object({
  studentId: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Za-z0-9-]+$/, 'letters, digits and dashes only'),
  name: z.string().trim().min(2).max(80),
  program: z.string().trim().max(80).default(''),
  email: z.union([z.literal(''), z.string().trim().email()]).default(''),
});

adminRouter.post(
  '/students',
  asyncHandler(async (req, res) => {
    const body = parse(studentBody, req.body);
    const studentId = body.studentId.toUpperCase();
    if (await Student.exists({ studentId })) throw new HttpError(409, `Student ID ${studentId} already exists`);
    const accessCode = generateAccessCode();
    await Student.create({ ...body, studentId, accessCodeHash: await hashSecret(accessCode), enrolledOn: dateKey(new Date()) });
    publish({ type: 'change', what: 'students' });
    reply(res, 201, 'Student added', { studentId, name: body.name, accessCode });
  }),
);

adminRouter.get(
  '/students/:id',
  asyncHandler(async (req, res) => {
    const days = Math.min(120, Math.max(7, Number(req.query.days) || 35));
    const profile = await studentProfile(String(req.params.id).toUpperCase(), days);
    if (!profile) throw new HttpError(404, 'Student not found');
    reply(res, 200, 'ok', profile);
  }),
);

adminRouter.patch(
  '/students/:id',
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ name: z.string().trim().min(2).max(80).optional(), program: z.string().trim().max(80).optional(), active: z.boolean().optional() }),
      req.body,
    );
    const updated = await Student.findOneAndUpdate({ studentId: String(req.params.id).toUpperCase() }, { $set: body }, { returnDocument: 'after' });
    if (!updated) throw new HttpError(404, 'Student not found');
    publish({ type: 'change', what: 'students' });
    reply(res, 200, 'Saved', { studentId: updated.studentId });
  }),
);

adminRouter.post(
  '/students/:id/reset-code',
  asyncHandler(async (req, res) => {
    const accessCode = generateAccessCode();
    const studentId = String(req.params.id).toUpperCase();
    const updated = await Student.findOneAndUpdate(
      { studentId },
      { $set: { accessCodeHash: await hashSecret(accessCode), lockedUntil: null, failCount: 0 } },
    );
    if (!updated) throw new HttpError(404, 'Student not found');
    await Session.deleteMany({ kind: 'student', subject: studentId }); // signs the old phone out
    reply(res, 200, 'New access code created', { studentId, accessCode });
  }),
);

// --- the student's registered phone (one per student) --------------------------
const NO_REQUEST = { id: null, platform: '', model: '', at: null, takenBy: null };

// Approve the phone that asked to sign in (lost or new phone). If it was registered to another student, it is taken
// off them. Every session of both students ends; the student signs in again on the approved phone.
adminRouter.post(
  '/students/:id/phone/approve',
  asyncHandler(async (req, res) => {
    const studentId = String(req.params.id).toUpperCase();
    const student = await Student.findOne({ studentId });
    if (!student) throw new HttpError(404, 'Student not found');
    const request = student.deviceRequest;
    if (!request?.id) throw new HttpError(409, 'There is no phone waiting for approval');
    const others = await Student.find({ 'device.id': request.id, studentId: { $ne: studentId } }, { studentId: 1 }).lean();
    if (others.length) {
      await Student.updateMany({ studentId: { $in: others.map((o) => o.studentId) } }, { $set: { device: { id: null, platform: '', model: '', boundAt: null } } });
      await Session.deleteMany({ kind: 'student', subject: { $in: others.map((o) => o.studentId) } });
    }
    student.device = { id: request.id, platform: request.platform ?? '', model: request.model ?? '', boundAt: new Date() };
    student.deviceRequest = NO_REQUEST;
    await student.save();
    await Session.deleteMany({ kind: 'student', subject: studentId });
    publish({ type: 'change', what: 'students' });
    const moved = others.length ? ` It was taken off ${others.map((o) => o.studentId).join(', ')}.` : '';
    reply(res, 200, `Phone approved. ${student.name} can sign in on it now.${moved}`);
  }),
);

adminRouter.post(
  '/students/:id/phone/decline',
  asyncHandler(async (req, res) => {
    const updated = await Student.findOneAndUpdate({ studentId: String(req.params.id).toUpperCase() }, { $set: { deviceRequest: NO_REQUEST } });
    if (!updated) throw new HttpError(404, 'Student not found');
    publish({ type: 'change', what: 'students' });
    reply(res, 200, 'Request declined');
  }),
);

// Forget the registered phone: the next phone the student signs in on becomes theirs. Signs them out everywhere.
adminRouter.delete(
  '/students/:id/phone',
  asyncHandler(async (req, res) => {
    const studentId = String(req.params.id).toUpperCase();
    const updated = await Student.findOneAndUpdate({ studentId }, { $set: { device: { id: null, platform: '', model: '', boundAt: null }, deviceRequest: NO_REQUEST } });
    if (!updated) throw new HttpError(404, 'Student not found');
    await Session.deleteMany({ kind: 'student', subject: studentId });
    publish({ type: 'change', what: 'students' });
    reply(res, 200, 'Phone removed. The next phone the student signs in on is registered.');
  }),
);

// --- manual marks (staff always win) -----------------------------------------
adminRouter.put(
  '/attendance/:id/:date',
  asyncHandler(async (req, res) => {
    const date = String(req.params.date);
    if (!isDateKey(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    if (date > dateKey(new Date())) throw new HttpError(400, 'Cannot mark a future day');
    const body = parse(z.object({ status: z.enum(['present', 'absent', 'excused']).nullable(), note: z.string().trim().max(200).default('') }), req.body);
    const studentId = String(req.params.id).toUpperCase();
    if (!(await Student.exists({ studentId }))) throw new HttpError(404, 'Student not found');
    await Attendance.findOneAndUpdate(
      { studentId, date },
      body.status
        ? { $set: { manualStatus: body.status, manualNote: body.note, manualBy: req.admin, manualAt: new Date() } }
        : { $set: { manualStatus: null, manualNote: '', manualBy: '', manualAt: null } },
      { upsert: true },
    );
    publish({ type: 'change', what: 'attendance' });
    reply(res, 200, body.status ? `Marked ${body.status}` : 'Manual mark removed');
  }),
);

// --- gates / beacons ---------------------------------------------------------
// Room keys never leave the server: beacons get them sealed, by Bluetooth Sync (POST /beacons/prepare + /confirm).

/** Signal of accepted check-ins in the last 7 days, per gate: what staff need to choose a minimum. */
async function signalStats(): Promise<Map<number, { count: number; weakest: number; p10: number; median: number; strongest: number }>> {
  const rows = await Checkin.aggregate<{ _id: number; rssi: number[] }>([
    { $match: { accepted: true, simulated: { $ne: true }, rssi: { $ne: null }, receivedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600_000) } } },
    { $sort: { receivedAt: -1 } },
    { $group: { _id: '$roomId', rssi: { $push: '$rssi' } } },
    { $project: { rssi: { $slice: ['$rssi', 2000] } } },
  ]);
  const at = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
  return new Map(
    rows.map((r) => {
      const sorted = [...r.rssi].sort((a, b) => a - b);
      return [r._id, { count: sorted.length, weakest: sorted[0]!, p10: at(sorted, 0.1), median: at(sorted, 0.5), strongest: sorted.at(-1)! }];
    }),
  );
}

adminRouter.get(
  '/gates',
  asyncHandler(async (_req, res) => {
    const [view, gates, signals] = await Promise.all([dayView(dateKey(new Date())), Gate.find().sort({ roomId: 1 }).lean(), signalStats()]);
    reply(
      res,
      200,
      'ok',
      gates.map((g) => {
        const today = view.gates.find((v) => v.roomId === g.roomId);
        return {
          roomId: g.roomId,
          name: g.name,
          kind: g.kind,
          location: g.location ?? '',
          active: g.active,
          keyFingerprint: g.keyFingerprint,
          keyIssued: Boolean(g.keyIssuedAt),
          beacon: gateBeaconView(g.beacon),
          lastCheckinAt: g.lastCheckinAt?.toISOString() ?? null,
          checkinsToday: today?.checkinsToday ?? 0,
          inRoomNow: today?.inRoomNow ?? 0,
          health: today?.health ?? null,
          minRssi: g.minRssi ?? null,
          txPower: g.txPower ?? null,
          signal: signals.get(g.roomId) ?? null,
        };
      }),
    );
  }),
);

const gateBody = z.object({
  roomId: z.number().int().min(0).max(65535).optional(),
  name: z.string().trim().min(2).max(60),
  kind: z.enum(['gate', 'classroom']).default('gate'),
  location: z.string().trim().max(80).default(''),
});

adminRouter.post(
  '/gates',
  asyncHandler(async (req, res) => {
    const body = parse(gateBody, req.body);
    let roomId = body.roomId;
    if (roomId === undefined) {
      const last = await Gate.findOne().sort({ roomId: -1 }).lean();
      roomId = (last?.roomId ?? 0) + 1;
    }
    if (await Gate.exists({ roomId })) throw new HttpError(409, `Room ID ${roomId} is already used`);
    const keyHex = generateKey();
    await Gate.create({ ...body, roomId, keyHex, keyFingerprint: keyFingerprint(keyHex), keyIssuedAt: null });
    publish({ type: 'change', what: 'gates' });
    // The key stays on the server. Next step: Sync the gate's beacon from the Gates page.
    reply(res, 201, 'Gate added', { roomId, keyFingerprint: keyFingerprint(keyHex) });
  }),
);

adminRouter.patch(
  '/gates/:roomId',
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(60).optional(),
        kind: z.enum(['gate', 'classroom']).optional(),
        location: z.string().trim().max(80).optional(),
        active: z.boolean().optional(),
        // weakest signal accepted from phones; null: any
        minRssi: z.number().int().min(-110).max(-30).nullable().optional(),
        // beacon transmit power at the next Sync; null: keep the beacon's
        txPower: z
          .number()
          .int()
          .refine((v) => (VALID_TX_POWER as readonly number[]).includes(v), `one of ${VALID_TX_POWER.join(', ')}`)
          .nullable()
          .optional(),
      }),
      req.body,
    );
    const updated = await Gate.findOneAndUpdate({ roomId: Number(req.params.roomId) }, { $set: body }, { returnDocument: 'after' });
    if (!updated) throw new HttpError(404, 'Gate not found');
    publish({ type: 'change', what: 'gates' });
    reply(res, 200, 'Saved');
  }),
);

// Bluetooth Sync, step 1: the dashboard read the beacon's INFO; answer with the sealed package for this gate.
// confirm: true moves a beacon from another gate, or replaces this gate's beacon, after staff agreed.
adminRouter.post(
  '/beacons/prepare',
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        roomId: z.number().int().min(0).max(65535),
        info: z.string().regex(/^[0-9a-fA-F]+$/).max(1024),
        confirm: z.boolean().default(false),
      }),
      req.body,
    );
    reply(res, 200, 'ok', await prepareSync({ infoHex: body.info, roomId: body.roomId, confirm: body.confirm, admin: req.admin ?? '' }));
  }),
);

// Bluetooth Sync, step 2: the beacon's RESULT. Checked, then the gate records its beacon as set up.
adminRouter.post(
  '/beacons/confirm',
  asyncHandler(async (req, res) => {
    const body = parse(z.object({ syncId: z.string().min(1).max(40), result: z.string().regex(/^[0-9a-fA-F]+$/).max(256) }), req.body);
    const done = await confirmSync({ syncId: body.syncId, resultHex: body.result });
    reply(res, 200, `${done.beacon.name} is set up for ${done.gate}`, done);
  }),
);

// --- reports -----------------------------------------------------------------
const rangeParams = (req: Request) => {
  const to = req.query.to && isDateKey(req.query.to) ? req.query.to : dateKey(new Date());
  const from = req.query.from && isDateKey(req.query.from) ? req.query.from : addDays(to, -6);
  if (from > to) throw new HttpError(400, 'from must be on or before to');
  if (addDays(from, 366) < to) throw new HttpError(400, 'At most one year at a time');
  return { from, to };
};

adminRouter.get(
  '/reports',
  asyncHandler(async (req, res) => {
    const { from, to } = rangeParams(req);
    const report = await rangeReport(from, to);
    reply(res, 200, 'ok', { from: report.from, to: report.to, days: report.days, students: report.students, overall: report.overall });
  }),
);

adminRouter.get(
  '/reports/export.csv',
  asyncHandler(async (req, res) => {
    const { from, to } = rangeParams(req);
    const report = await rangeReport(from, to);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="attendance_${from}_to_${report.to}.csv"` });
    res.send('﻿' + toCsv(report.csvRows)); // BOM so Excel reads UTF-8 names correctly
  }),
);

// --- settings ----------------------------------------------------------------
adminRouter.get('/settings', asyncHandler(async (_req, res) => reply(res, 200, 'ok', await getSettings())));

adminRouter.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM, 24-hour');
    const body = parse(
      z.object({
        schoolName: z.string().trim().min(2).max(80),
        onTimeUntil: hhmm,
        absentAfter: hhmm,
        startsAt: hhmm.optional(),
        endsAt: hhmm.optional(),
        minPresencePercent: z.number().int().min(0).max(100).optional(),
        workingDays: z.array(z.number().int().min(0).max(6)).max(7),
      }),
      req.body,
    );
    if (parseHHMM(body.absentAfter) <= parseHHMM(body.onTimeUntil)) throw new HttpError(400, '"Absent after" must be later than "On time until"');
    const current = await getSettings();
    const startsAt = parseHHMM(body.startsAt ?? current.startsAt);
    const endsAt = parseHHMM(body.endsAt ?? current.endsAt);
    if (endsAt <= startsAt) throw new HttpError(400, '"Class ends" must be later than "Class starts"');
    if (parseHHMM(body.onTimeUntil) < startsAt) throw new HttpError(400, '"On time until" cannot be before "Class starts"');
    await Settings.findOneAndUpdate({ _id: 'rules' }, { $set: { ...body, workingDays: [...new Set(body.workingDays)].sort() } }, { upsert: true });
    publish({ type: 'change', what: 'settings' });
    reply(res, 200, 'Saved', await getSettings());
  }),
);

// --- demo simulator ------------------------------------------------------------
adminRouter.post(
  '/simulate/arrivals',
  asyncHandler(async (req, res) => {
    if (!config.demoMode) throw new HttpError(403, 'Demo mode is off');
    const { count } = parse(z.object({ count: z.number().int().min(1).max(50).default(5) }), req.body ?? {});
    const result = await simulateArrivals(count);
    reply(res, 200, result.scheduled ? `${result.scheduled} students are walking in` : 'Everyone has already arrived', result);
  }),
);

adminRouter.post(
  '/simulate/checkin',
  asyncHandler(async (req, res) => {
    if (!config.demoMode) throw new HttpError(403, 'Demo mode is off');
    const body = parse(z.object({ studentId: z.string().min(1), roomId: z.number().int(), wrongCode: z.boolean().default(false) }), req.body);
    const outcome = await simulateCheckin(body.studentId.toUpperCase(), body.roomId, { wrongCode: body.wrongCode });
    reply(res, 200, outcome.message, outcome.data);
  }),
);
