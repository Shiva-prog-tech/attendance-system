// Empty POC database for a real test: no demo students, no history. WIPES the POC collections (never the CRM).
//   npm run reset           removes every student, check-in, attendance record and sign-in, puts the class
//                           times back to their defaults, and leaves one gate (Main Gate, room 1) whose beacon
//                           still has to be set up from the dashboard's Gates page.
// Demo data again: npm run seed
import { rmSync } from 'node:fs';

import mongoose from 'mongoose';

import { config } from './config.js';
import { generateKey, keyFingerprint } from './lib/rotatingCode.js';
import { Attendance, Checkin, Gate, Session, Settings, Student } from './models/index.js';

await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 5000 });
const before = {
  students: await Student.countDocuments(),
  checkins: await Checkin.countDocuments(),
  attendance: await Attendance.countDocuments(),
  gates: await Gate.countDocuments(),
};
// Only this POC's own collections are cleared, never the whole database.
await Promise.all([Student.deleteMany({}), Gate.deleteMany({}), Checkin.deleteMany({}), Attendance.deleteMany({}), Session.deleteMany({}), Settings.deleteMany({})]);
await mongoose.connection.syncIndexes();

// A placeholder key nobody has seen: "Set up beacon" on the Gates page replaces it and shows the new one once.
const keyHex = generateKey();
await Gate.create({ roomId: 1, name: 'Main Gate', kind: 'gate', location: 'Entrance', keyHex, keyFingerprint: keyFingerprint(keyHex), keyIssuedAt: null });
await Settings.create({ _id: 'rules' });
rmSync(new URL('../.data/seed-credentials.csv', import.meta.url), { force: true });

console.log(`Emptied ${config.mongoUrl}`);
console.log(`  removed ${before.students} students, ${before.checkins} check-ins, ${before.attendance} attendance days, ${before.gates} gates, all sign-ins`);
console.log('  kept: one gate, "Main Gate" (room 1), waiting for its beacon');
console.log('  next: open the dashboard (sign in again), add your students, then Gates > Set up beacon');
await mongoose.disconnect();
