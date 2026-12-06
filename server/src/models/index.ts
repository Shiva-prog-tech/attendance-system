import mongoose, { Schema, type InferSchemaType } from 'mongoose';

// --- students ---------------------------------------------------------------
const studentSchema = new Schema(
  {
    studentId: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    program: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    accessCodeHash: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    enrolledOn: { type: String, required: true }, // YYYY-MM-DD; earlier days do not count
    // wrong-code lockout
    failCount: { type: Number, default: 0 },
    failWindowStart: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    lastDevice: {
      platform: String,
      model: String,
      osVersion: String,
      appVersion: String,
      seenAt: Date,
    },
  },
  { timestamps: true },
);
export type StudentDoc = InferSchemaType<typeof studentSchema>;
export const Student = mongoose.model('Student', studentSchema, 'students');

// --- gates / rooms (one ESP32 beacon each) ---------------------------------
const gateSchema = new Schema(
  {
    roomId: { type: Number, required: true, unique: true, min: 0, max: 65535 }, // iBeacon major
    name: { type: String, required: true, trim: true },
    kind: { type: String, enum: ['gate', 'classroom'], default: 'gate' },
    location: { type: String, default: '', trim: true },
    // POC: the room key lives in this database. A pilot keeps it in a secrets manager (docs/05 §4).
    keyHex: { type: String, required: true, select: false },
    keyFingerprint: { type: String, required: true },
    active: { type: Boolean, default: true },
    lastCheckinAt: { type: Date, default: null },
    // When staff last saw this gate's key (to set up its ESP32). null: the beacon has never been set up.
    keyIssuedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
export type GateDoc = InferSchemaType<typeof gateSchema>;
export const Gate = mongoose.model('Gate', gateSchema, 'gates');

// --- every check-in the phones send (accepted or not) ----------------------
const checkinSchema = new Schema({
  studentId: { type: String, required: true, index: true },
  roomId: { type: Number, required: true },
  code: { type: Number, required: true },
  rssi: { type: Number, default: null },
  trigger: { type: String, default: '' },
  platform: { type: String, default: '' },
  osVersion: { type: String, default: '' },
  deviceModel: { type: String, default: '' },
  appVersion: { type: String, default: '' },
  observedAt: { type: Date, default: null },
  receivedAt: { type: Date, required: true },
  accepted: { type: Boolean, required: true },
  reason: { type: String, required: true }, // ok | invalid_code | unknown_room | room_inactive | locked
  slotOffset: { type: Number, default: null },
  simulated: { type: Boolean, default: false },
});
checkinSchema.index({ receivedAt: -1 });
checkinSchema.index({ studentId: 1, receivedAt: -1 });
checkinSchema.index({ roomId: 1, receivedAt: -1 });
export type CheckinDoc = InferSchemaType<typeof checkinSchema>;
export const Checkin = mongoose.model('Checkin', checkinSchema, 'checkins');

// --- one row per student per day -------------------------------------------
const attendanceSchema = new Schema(
  {
    studentId: { type: String, required: true },
    date: { type: String, required: true }, // YYYY-MM-DD, Asia/Kolkata
    firstSeenAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
    firstRoomId: { type: Number, default: null },
    checkinCount: { type: Number, default: 0 },
    manualStatus: { type: String, enum: ['present', 'absent', 'excused', null], default: null },
    manualNote: { type: String, default: '' },
    manualBy: { type: String, default: '' },
    manualAt: { type: Date, default: null },
  },
  { timestamps: true },
);
attendanceSchema.index({ studentId: 1, date: 1 }, { unique: true });
attendanceSchema.index({ date: 1 });
export type AttendanceDoc = InferSchemaType<typeof attendanceSchema>;
export const Attendance = mongoose.model('Attendance', attendanceSchema, 'attendance');

// --- login sessions (students: app bearer token; staff: dashboard cookie) --
const sessionSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  kind: { type: String, enum: ['student', 'admin'], required: true },
  subject: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = mongoose.model('Session', sessionSchema, 'sessions');

// --- attendance rules (single document) ------------------------------------
const settingsSchema = new Schema(
  {
    _id: { type: String, default: 'rules' },
    schoolName: { type: String, default: 'IMS Learning Centre' },
    onTimeUntil: { type: String, default: '09:15' }, // HH:MM
    absentAfter: { type: String, default: '11:00' }, // HH:MM
    workingDays: { type: [Number], default: [0, 1, 2, 3, 4, 5, 6] },
  },
  { timestamps: true },
);
export type SettingsDoc = InferSchemaType<typeof settingsSchema>;
export const Settings = mongoose.model('Settings', settingsSchema, 'settings');
