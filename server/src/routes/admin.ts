// Staff dashboard API. Session in an httpOnly cookie set by POST /login.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';

import { config } from '../config.js';
import { constantTimeEquals, generateAccessCode, hashSecret, newToken, tokenHash } from '../lib/auth.js';
import { HttpError, asyncHandler, parse, readCookie, reply } from '../lib/http.js';
import { phoneAccess } from '../lib/phoneAccess.js';
import { generateKey, keyFingerprint } from '../lib/rotatingCode.js';
import { addDays, dateKey, isDateKey, parseHHMM } from '../lib/time.js';
import { Attendance, Checkin, Gate, Session, Settings, Student } from '../models/index.js';
import { dayView, rangeReport, studentProfile, toCsv } from '../services/attendance.js';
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
const provisionCommand = (roomId: number, keyHex: string) =>
  `powershell -ExecutionPolicy Bypass -File provision-beacon.ps1 -Room ${roomId} -Key ${keyHex} -SetTime`;

adminRouter.get(
  '/gates',
  asyncHandler(async (_req, res) => {
    const view = await dayView(dateKey(new Date()));
    const gates = await Gate.find().sort({ roomId: 1 }).lean();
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
          lastCheckinAt: g.lastCheckinAt?.toISOString() ?? null,
          checkinsToday: today?.checkinsToday ?? 0,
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
    await Gate.create({ ...body, roomId, keyHex, keyFingerprint: keyFingerprint(keyHex), keyIssuedAt: new Date() });
    publish({ type: 'change', what: 'gates' });
    // The key is returned once, so staff can set up the ESP32. It is never listed again.
    reply(res, 201, 'Gate added', { roomId, keyHex, keyFingerprint: keyFingerprint(keyHex), provisionCommand: provisionCommand(roomId, keyHex) });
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
      }),
      req.body,
    );
    const updated = await Gate.findOneAndUpdate({ roomId: Number(req.params.roomId) }, { $set: body }, { returnDocument: 'after' });
    if (!updated) throw new HttpError(404, 'Gate not found');
    publish({ type: 'change', what: 'gates' });
    reply(res, 200, 'Saved');
  }),
);

adminRouter.post(
  '/gates/:roomId/new-key',
  asyncHandler(async (req, res) => {
    const roomId = Number(req.params.roomId);
    const keyHex = generateKey();
    const updated = await Gate.findOneAndUpdate({ roomId }, { $set: { keyHex, keyFingerprint: keyFingerprint(keyHex), keyIssuedAt: new Date() } });
    if (!updated) throw new HttpError(404, 'Gate not found');
    publish({ type: 'change', what: 'gates' });
    reply(res, 200, 'New key created. Set up the beacon again with it.', {
      roomId,
      keyHex,
      keyFingerprint: keyFingerprint(keyHex),
      provisionCommand: provisionCommand(roomId, keyHex),
    });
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
        workingDays: z.array(z.number().int().min(0).max(6)).max(7),
      }),
      req.body,
    );
    if (parseHHMM(body.absentAfter) <= parseHHMM(body.onTimeUntil)) throw new HttpError(400, '"Absent after" must be later than "On time until"');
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
