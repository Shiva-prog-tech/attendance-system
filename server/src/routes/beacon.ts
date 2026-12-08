// Endpoints the phone app calls. Same contract as docs/05 §3, plus the phone registration and time in the room:
//   POST {base}/test-login   { tester_id, access_code, device_id, device_model?, platform? }
//                            -> { token, tester: { id, name }, expires_at, policy }
//   POST {base}/checkins     Authorization: Bearer <token>
//   POST {base}/exits        { room, observed_at }: the phone left the room (last heard the beacon at observed_at)
//   GET  {base}/policy       detection rules (signal limit per room, check-in interval)
//   GET  {base}/checkins/me
import { createHash } from 'node:crypto';

import { Router, type Request } from 'express';
import { z } from 'zod';

import { config } from '../config.js';
import { newToken, tokenHash, verifySecret } from '../lib/auth.js';
import { HttpError, asyncHandler, parse, reply } from '../lib/http.js';
import { Checkin, Gate, Session, Student } from '../models/index.js';
import { processCheckin, processExit } from '../services/checkins.js';
import { publish } from '../services/events.js';
import { phonePolicy } from '../services/policy.js';

export const beaconRouter = Router();

const loginBody = z.object({
  tester_id: z.string().trim().min(1).max(40),
  access_code: z.string().trim().min(1).max(40),
  // The phone's app-specific ID (Android ID / iOS identifierForVendor). Stored only as a hash.
  device_id: z.string().trim().min(4).max(200).optional(),
  device_model: z.string().trim().max(80).default(''),
  platform: z.string().trim().max(20).default(''),
});

/** What is stored for a phone: a hash, so the raw ID never sits in the database. */
export const deviceKey = (platform: string, deviceId: string): string =>
  createHash('sha256').update(`ims-device:${platform.toLowerCase()}:${deviceId}`).digest('hex').slice(0, 40);

const dateText = (d: Date | null | undefined) =>
  d ? new Intl.DateTimeFormat('en-IN', { timeZone: config.timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(d) : '';

// Access codes are 6 digits: cap wrong guesses per student ID (in memory; fine for one POC server).
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map<string, { count: number; since: number }>();

beaconRouter.post(
  '/test-login',
  asyncHandler(async (req, res) => {
    const body = parse(loginBody, req.body);
    const id = body.tester_id.toUpperCase();
    const now = Date.now();
    const failures = loginFailures.get(id);
    if (failures && now - failures.since < LOGIN_WINDOW_MS && failures.count >= LOGIN_MAX_FAILURES) {
      return reply(res, 429, 'Too many wrong attempts. Wait 15 minutes or ask staff to reset your code.');
    }
    const student = await Student.findOne({ studentId: id, active: true }).select('+accessCodeHash');
    // Same reply for unknown ID and wrong code.
    const valid = student ? await verifySecret(body.access_code, student.accessCodeHash) : false;
    if (!student || !valid) {
      const fresh = !failures || now - failures.since >= LOGIN_WINDOW_MS;
      loginFailures.set(id, fresh ? { count: 1, since: now } : { count: failures.count + 1, since: failures.since });
      return reply(res, 401, 'Student ID or access code is wrong');
    }
    loginFailures.delete(id);

    // One phone per student (real-world rule): the first phone is registered, another needs staff approval.
    if (!body.device_id) {
      return reply(res, 426, 'Update the IMS Attendance app: this version can no longer sign in.', { reason: 'update_app' });
    }
    const key = deviceKey(body.platform, body.device_id);
    const request = { id: key, platform: body.platform, model: body.device_model, at: new Date() };
    const owner = await Student.findOne({ 'device.id': key, studentId: { $ne: student.studentId } }, { studentId: 1 }).lean();
    if (owner) {
      student.deviceRequest = { ...request, takenBy: owner.studentId };
      await student.save();
      publish({ type: 'change', what: 'students' });
      return reply(res, 403, 'This phone is registered to another student. Each student checks in from their own phone. If this phone is now yours, ask staff to move it to your ID, then sign in again.', {
        reason: 'device_taken',
      });
    }
    if (student.device?.id && student.device.id !== key) {
      student.deviceRequest = { ...request, takenBy: null };
      await student.save();
      publish({ type: 'change', what: 'students' });
      const model = student.device.model ? ` (${student.device.model})` : '';
      return reply(res, 403, `Your ID is registered to another phone${model} since ${dateText(student.device.boundAt)}. Ask staff to approve this phone, then sign in again.`, {
        reason: 'device_mismatch',
      });
    }
    if (!student.device?.id) {
      student.device = { id: key, platform: body.platform, model: body.device_model, boundAt: new Date() };
    }
    student.deviceRequest = { id: null, platform: '', model: '', at: null, takenBy: null };
    await student.save();

    // Signed in on this phone only: earlier sessions (this or an old phone) stop working.
    await Session.deleteMany({ kind: 'student', subject: student.studentId });
    const token = newToken();
    const expiresAt = new Date(Date.now() + config.studentSessionDays * 24 * 3600 * 1000);
    await Session.create({ tokenHash: tokenHash(token), kind: 'student', subject: student.studentId, deviceId: key, expiresAt });
    reply(res, 200, 'Signed in', {
      token,
      tester: { id: student.studentId, name: student.name },
      expires_at: expiresAt.toISOString(),
      policy: await phonePolicy(),
    });
  }),
);

async function requireStudent(req: Request): Promise<string> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'Sign in again', { accepted: false, reason: 'unauthorized' });
  const session = await Session.findOne({ tokenHash: tokenHash(token), kind: 'student', expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw new HttpError(401, 'Sign in again', { accepted: false, reason: 'unauthorized' });
  // The token belongs to the phone registered at sign-in. Staff moving the student to another phone ends it.
  const student = session.deviceId ? await Student.findOne({ studentId: session.subject }, { 'device.id': 1 }).lean() : null;
  if (!student || student.device?.id !== session.deviceId) {
    await Session.deleteOne({ _id: session._id });
    throw new HttpError(401, 'Sign in again', { accepted: false, reason: 'unauthorized' });
  }
  return session.subject;
}

const checkinBody = z.object({
  user: z.string().max(60).optional(), // logged by the phone, never trusted for identity
  room: z.number().int().min(0).max(65535),
  code: z.number().int().min(0).max(65535),
  rssi: z.number().int().min(-127).max(20).nullable().optional(),
  observed_at: z.string().max(40).nullable().optional(),
  trigger: z.string().max(20).optional(),
  platform: z.string().max(20).optional(),
  os_version: z.string().max(40).optional(),
  device_model: z.string().max(80).optional(),
  app_version: z.string().max(40).optional(),
  // true: the phone heard the beacon at observed_at but could not send then (no network); checked at that time
  delayed: z.boolean().optional(),
  // the phone checks in again this often while inside (seconds); 0: it cannot (iPhone in the background)
  heartbeat_s: z.number().int().min(0).max(3600).optional(),
});

const exitBody = z.object({
  room: z.number().int().min(0).max(65535).nullable().optional(),
  observed_at: z.string().max(40).nullable().optional(),
});

beaconRouter.post(
  '/checkins',
  asyncHandler(async (req, res) => {
    const studentId = await requireStudent(req);
    const body = parse(checkinBody, req.body);
    const outcome = await processCheckin(studentId, body);
    reply(res, outcome.httpStatus, outcome.message, outcome.data);
  }),
);

beaconRouter.post(
  '/exits',
  asyncHandler(async (req, res) => {
    const studentId = await requireStudent(req);
    const outcome = await processExit(studentId, parse(exitBody, req.body));
    reply(res, outcome.httpStatus, outcome.message, outcome.data);
  }),
);

beaconRouter.get(
  '/policy',
  asyncHandler(async (req, res) => {
    await requireStudent(req);
    reply(res, 200, 'ok', await phonePolicy());
  }),
);

beaconRouter.get(
  '/checkins/me',
  asyncHandler(async (req, res) => {
    const studentId = await requireStudent(req);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const [items, gates] = await Promise.all([
      Checkin.find({ studentId }).sort({ receivedAt: -1 }).limit(limit).lean(),
      Gate.find({}, { roomId: 1, name: 1 }).lean(),
    ]);
    const names = new Map(gates.map((g) => [g.roomId, g.name]));
    reply(
      res,
      200,
      'ok',
      items.map((c) => ({ at: c.receivedAt, room: c.roomId, gate: names.get(c.roomId) ?? null, accepted: c.accepted, reason: c.reason })),
    );
  }),
);
