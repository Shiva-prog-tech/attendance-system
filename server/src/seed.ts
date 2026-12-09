// Demo data for the POC database. WIPES the POC collections (never the CRM).
//   npm run seed            48 students, 3 gates, 3 weeks of history, this morning's arrivals so far
import { mkdirSync, writeFileSync } from 'node:fs';

import mongoose from 'mongoose';

import { config } from './config.js';
import { generateAccessCode, hashSecret } from './lib/auth.js';
import { generateKey, keyFingerprint } from './lib/rotatingCode.js';
import { addDays, dateKey, instantAt, minutesOfDay, parseHHMM, weekdayOfKey } from './lib/time.js';
import { Attendance, Checkin, Exit, Gate, Session, Settings, Student } from './models/index.js';

// Small deterministic PRNG so every seed looks the same.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(2026);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const normal = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());

const NAMES = [
  'Aarav Sharma', 'Ananya Iyer', 'Rohan Mehta', 'Priya Nair', 'Kabir Singh', 'Ishita Rao', 'Vihaan Gupta', 'Diya Menon',
  'Arjun Reddy', 'Meera Pillai', 'Aditya Joshi', 'Sneha Kulkarni', 'Karthik Subramanian', 'Pooja Desai', 'Rahul Verma', 'Neha Kapoor',
  'Siddharth Bose', 'Kavya Hegde', 'Aniket Patil', 'Riya Banerjee', 'Varun Malhotra', 'Tanvi Shetty', 'Nikhil Chauhan', 'Aditi Mishra',
  'Harsh Agarwal', 'Shreya Ghosh', 'Yash Thakur', 'Nandini Krishnan', 'Omkar Jadhav', 'Sana Shaikh', 'Dev Bhatt', 'Lakshmi Venkatesh',
  'Manav Saxena', 'Pallavi Deshpande', 'Kunal Arora', 'Zoya Khan', 'Abhishek Pandey', 'Gauri Phadke', 'Tushar Naik', 'Mira Fernandes',
  'Pranav Kulkarni', 'Esha Chatterjee', 'Rajat Bhatia', 'Anjali Tiwari', 'Samar Ahmed', 'Bhavya Jain', 'Chirag Shah', 'Divya Raghavan',
] as const;
const PROGRAMS = ['CAT 2026 · Morning batch', 'CAT 2026 · Weekend batch', 'GMAT Focus · Batch 3', 'CUET 2027 · Batch A'] as const;
const GATES = [
  { roomId: 1, name: 'Main Gate', kind: 'gate', location: 'Ground floor entrance' },
  { roomId: 2, name: 'North Gate', kind: 'gate', location: 'Parking side' },
  { roomId: 3, name: 'Library', kind: 'classroom', location: 'First floor' },
] as const;
const HISTORY_DAYS = 21;

await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 5000 });
console.log(`Seeding ${config.mongoUrl} (POC database only)`);
// Only this POC's own collections are cleared, never the whole database.
await Promise.all([Student.deleteMany({}), Gate.deleteMany({}), Checkin.deleteMany({}), Exit.deleteMany({}), Attendance.deleteMany({}), Session.deleteMany({}), Settings.deleteMany({})]);
await mongoose.connection.syncIndexes();

const settings = await Settings.create({ _id: 'rules', schoolName: 'IMS Learning Centre · Andheri', onTimeUntil: '09:15', absentAfter: '11:00' });
const onTime = parseHHMM(settings.onTimeUntil);

await Gate.insertMany(
  GATES.map((g) => {
    const keyHex = generateKey();
    return { ...g, keyHex, keyFingerprint: keyFingerprint(keyHex) };
  }),
);

const now = new Date();
const today = dateKey(now);
const nowMinutes = minutesOfDay(now);
const firstDay = addDays(today, -HISTORY_DAYS);

// Students, each with a habit: how reliably they come and how punctual they are.
const credentials: string[] = ['student_id,name,program,access_code'];
const students = [];
for (let i = 0; i < NAMES.length; i++) {
  const studentId = `IMS${String(2026001 + i)}`;
  const accessCode = generateAccessCode();
  credentials.push(`${studentId},${NAMES[i]},${PROGRAMS[i % PROGRAMS.length]},${accessCode}`);
  students.push({
    doc: {
      studentId,
      name: NAMES[i]!,
      program: PROGRAMS[i % PROGRAMS.length]!,
      email: `${NAMES[i]!.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`,
      accessCodeHash: await hashSecret(accessCode),
      enrolledOn: firstDay,
    },
    reliability: 0.72 + rand() * 0.26,
    punctuality: normal() * 9 - 14, // typical arrival, minutes relative to the cut-off
  });
}
await Student.insertMany(students.map((s) => s.doc));

const checkins: Record<string, unknown>[] = [];
const records: Record<string, unknown>[] = [];
const entryGates = GATES.filter((g) => g.kind === 'gate');

for (let d = firstDay; d <= today; d = addDays(d, 1)) {
  const isToday = d === today;
  if (!isToday && weekdayOfKey(d) === 0 && rand() < 0.5) continue; // some quiet Sundays
  for (const s of students) {
    const roll = rand();
    if (!isToday && roll > s.reliability) {
      if (rand() < 0.15) records.push({ studentId: s.doc.studentId, date: d, manualStatus: 'excused', manualNote: pick(['Medical leave', 'Family function', 'Mock test at another centre']), manualBy: config.adminEmail, manualAt: instantAt(d, 12 * 60) });
      continue;
    }
    if (isToday && roll > 0.86) continue; // some have not come in yet
    let arrival = Math.round(onTime + s.punctuality + normal() * 7);
    arrival = Math.max(onTime - 50, Math.min(onTime + 55, arrival));
    if (isToday && arrival >= nowMinutes) continue; // only arrivals that already happened
    const at = instantAt(d, arrival, Math.floor(rand() * 60));
    const gate = pick(entryGates);
    const second = rand() < 0.35; // walked past the library later
    if (rand() < 0.03) {
      checkins.push({ studentId: s.doc.studentId, roomId: gate.roomId, code: Math.floor(rand() * 65536), rssi: -88, trigger: 'enter', platform: 'android', receivedAt: new Date(at.getTime() - 40_000), accepted: false, reason: 'invalid_code', simulated: true });
    }
    checkins.push({ studentId: s.doc.studentId, roomId: gate.roomId, code: Math.floor(rand() * 65536), rssi: -50 - Math.floor(rand() * 30), trigger: 'enter', platform: rand() < 0.7 ? 'android' : 'ios', observedAt: at, receivedAt: at, accepted: true, reason: 'ok', slotOffset: 0, simulated: true });
    const later = new Date(at.getTime() + (40 + Math.floor(rand() * 120)) * 60_000);
    const secondHappened = second && (!isToday || later < now);
    if (secondHappened) {
      checkins.push({ studentId: s.doc.studentId, roomId: 3, code: Math.floor(rand() * 65536), rssi: -60, trigger: 'enter', platform: 'android', observedAt: later, receivedAt: later, accepted: true, reason: 'ok', slotOffset: 0, simulated: true });
    }
    records.push({ studentId: s.doc.studentId, date: d, firstSeenAt: at, lastSeenAt: secondHappened ? later : at, firstRoomId: gate.roomId, checkinCount: secondHappened ? 2 : 1 });
  }
}
await Checkin.insertMany(checkins);
await Attendance.insertMany(records);
const lastByGate = await Checkin.aggregate<{ _id: number; last: Date }>([{ $match: { accepted: true } }, { $group: { _id: '$roomId', last: { $max: '$receivedAt' } } }]);
for (const g of lastByGate) await Gate.updateOne({ roomId: g._id }, { $set: { lastCheckinAt: g.last } });

mkdirSync(new URL('../.data/', import.meta.url), { recursive: true });
const credFile = new URL('../.data/seed-credentials.csv', import.meta.url);
writeFileSync(credFile, credentials.join('\n') + '\n');

const todayCount = records.filter((r) => r.date === today && r.firstSeenAt).length;
console.log(`  ${students.length} students, ${GATES.length} gates, ${records.length} attendance days, ${checkins.length} check-ins`);
console.log(`  today (${today}): ${todayCount} already arrived; the rest can be simulated from the dashboard`);
console.log(`  student logins for the phone app: server/.data/seed-credentials.csv`);
console.log(`  e.g. ${credentials[1]!.split(',')[0]} / ${credentials[1]!.split(',')[3]} (${credentials[1]!.split(',')[1]})`);
console.log('  ESP32 beacons: the dashboard\'s Gates page creates a new key and the set-up command for each gate.');
await mongoose.disconnect();
