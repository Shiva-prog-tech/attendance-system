// Endpoints the phone app calls. Same contract as docs/05 §3, so the app works unchanged:
//   POST {base}/test-login   { tester_id, access_code } -> { token, tester: { id, name }, expires_at }
//   POST {base}/checkins     Authorization: Bearer <token>
//   GET  {base}/checkins/me
import { Router, type Request } from 'express';
import { z } from 'zod';

import { config } from '../config.js';
import { newToken, tokenHash, verifySecret } from '../lib/auth.js';
import { HttpError, asyncHandler, parse, reply } from '../lib/http.js';
import { Checkin, Gate, Session, Student } from '../models/index.js';
import { processCheckin } from '../services/checkins.js';

export const beaconRouter = Router();

const loginBody = z.object({
  tester_id: z.string().trim().min(1).max(40),
  access_code: z.string().trim().min(1).max(40),
});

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

    const token = newToken();
    const expiresAt = new Date(Date.now() + config.studentSessionDays * 24 * 3600 * 1000);
    await Session.create({ tokenHash: tokenHash(token), kind: 'student', subject: student.studentId, expiresAt });
    reply(res, 200, 'Signed in', {
      token,
      tester: { id: student.studentId, name: student.name },
      expires_at: expiresAt.toISOString(),
    });
  }),
);

async function requireStudent(req: Request): Promise<string> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'Sign in again', { accepted: false, reason: 'unauthorized' });
  const session = await Session.findOne({ tokenHash: tokenHash(token), kind: 'student', expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw new HttpError(401, 'Sign in again', { accepted: false, reason: 'unauthorized' });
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
