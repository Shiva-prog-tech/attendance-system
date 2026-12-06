import { codeAt } from '../lib/rotatingCode.js';
import { dateKey } from '../lib/time.js';
import { Attendance, Gate, Student } from '../models/index.js';
import { processCheckin } from './checkins.js';

// Demo only: make check-ins that look exactly like a phone's. The code is computed from the gate's key
// for the current 30-second slot, and goes through the same verification as a real check-in.

export async function simulateCheckin(studentId: string, roomId: number, opts: { wrongCode?: boolean } = {}) {
  const gate = await Gate.findOne({ roomId }).select('+keyHex');
  if (!gate) throw new Error(`no gate ${roomId}`);
  const now = new Date();
  const code = codeAt(gate.keyHex, gate.roomId, now.getTime() / 1000);
  return processCheckin(
    studentId,
    {
      room: gate.roomId,
      code: opts.wrongCode ? (code + 1 + Math.floor(Math.random() * 1000)) & 0xffff : code,
      rssi: -55 - Math.floor(Math.random() * 25),
      observed_at: now.toISOString(),
      trigger: 'enter',
      platform: 'simulator',
      device_model: 'Dashboard simulator',
      app_version: 'demo',
    },
    { simulated: true, now },
  );
}

/** Students who have not checked in today walk through a gate, a few seconds apart. */
export async function simulateArrivals(count: number, spacingMs = 2500): Promise<{ scheduled: number; names: string[] }> {
  const today = dateKey(new Date());
  const [students, seen, gates] = await Promise.all([
    Student.find({ active: true }, { studentId: 1, name: 1 }).lean(),
    Attendance.find({ date: today, $or: [{ firstSeenAt: { $ne: null } }, { manualStatus: { $ne: null } }] }, { studentId: 1 }).lean(),
    Gate.find({ active: true }, { roomId: 1, kind: 1 }).lean(),
  ]);
  if (gates.length === 0) return { scheduled: 0, names: [] };
  const done = new Set(seen.map((s) => s.studentId));
  const waiting = students.filter((s) => !done.has(s.studentId));
  // shuffle
  for (let i = waiting.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [waiting[i], waiting[j]] = [waiting[j]!, waiting[i]!];
  }
  const chosen = waiting.slice(0, Math.max(0, Math.min(count, 50)));
  const entryGates = gates.filter((g) => g.kind === 'gate');
  const pool = entryGates.length > 0 ? entryGates : gates;
  chosen.forEach((s, i) => {
    const gate = pool[Math.floor(Math.random() * pool.length)]!;
    setTimeout(() => {
      simulateCheckin(s.studentId, gate.roomId).catch((err) => console.error('simulate', err));
    }, i * spacingMs);
  });
  return { scheduled: chosen.length, names: chosen.map((s) => s.name) };
}
