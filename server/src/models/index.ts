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
    // One phone per student. The first phone that signs in is registered; another phone can sign in only after staff
    // approve it (deviceRequest), so a friend cannot check in for you with your ID and access code.
    device: {
      id: { type: String, default: null }, // SHA-256 of the phone's app-specific ID, never the raw ID
      platform: { type: String, default: '' },
      model: { type: String, default: '' },
      boundAt: { type: Date, default: null },
    },
    // A different phone tried to sign in as this student. takenBy: that phone is registered to another student.
    deviceRequest: {
      id: { type: String, default: null },
      platform: { type: String, default: '' },
      model: { type: String, default: '' },
      at: { type: Date, default: null },
      takenBy: { type: String, default: null },
    },
  },
  { timestamps: true },
);
studentSchema.index({ 'device.id': 1 }, { sparse: true });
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
    // Weakest signal (dBm) accepted from a phone for this room; null accepts any. Stops check-ins from the corridor or
    // the next room. Phones get it with every reply and ignore weaker readings themselves.
    minRssi: { type: Number, default: null },
    // Beacon transmit power (dBm) written at the next Sync; null keeps what the beacon has. Lower = smaller range.
    txPower: { type: Number, default: null },
    // When a beacon last confirmed this gate's key (Bluetooth Sync). null: no beacon set up yet.
    keyIssuedAt: { type: Date, default: null },
    // The ESP32 that broadcasts for this gate, as it reported itself during the last Sync.
    beacon: {
      deviceId: { type: String, default: null }, // 12 hex: the board's factory MAC address
      publicKey: { type: String, default: null }, // hex, 65 bytes (P-256)
      firmware: { type: String, default: '' },
      syncedAt: { type: Date, default: null },
      clockOffsetMs: { type: Number, default: null }, // beacon clock minus server clock, at the end of the Sync
      rtc: { type: Boolean, default: false }, // battery clock module fitted
    },
  },
  { timestamps: true },
);
gateSchema.index({ 'beacon.deviceId': 1 }, { sparse: true });
export type GateDoc = InferSchemaType<typeof gateSchema>;
export const Gate = mongoose.model('Gate', gateSchema, 'gates');

// --- a Bluetooth Sync in progress (between "prepare" and "confirm"; gone after 5 minutes) ---
const beaconSyncSchema = new Schema({
  deviceId: { type: String, required: true },
  roomId: { type: Number, required: true },
  nonce: { type: String, required: true }, // hex, from the beacon's INFO
  macKey: { type: String, required: true, select: false }, // hex: checks the beacon's RESULT
  keyFingerprint: { type: String, required: true }, // the key the package carried
  publicKey: { type: String, required: true },
  firmware: { type: String, default: '' },
  rtc: { type: Boolean, default: false },
  createdBy: { type: String, default: '' },
  expiresAt: { type: Date, required: true },
});
beaconSyncSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const BeaconSync = mongoose.model('BeaconSync', beaconSyncSchema, 'beacon_syncs');

// --- server secrets that must outlive "npm run reset" (never deleted by reset or seed) ---
// beacon-signing-key: the P-256 key beacons trust after their first Sync. Lose it and every beacon needs a
// factory reset (BOOT button 10 s) before it accepts this server again.
const serverSecretSchema = new Schema(
  {
    _id: { type: String, required: true },
    value: { type: String, required: true },
  },
  { timestamps: true },
);
export const ServerSecret = mongoose.model('ServerSecret', serverSecretSchema, 'server_secrets');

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
  reason: { type: String, required: true }, // ok | invalid_code | too_late | weak_signal | update_app | unknown_room | room_inactive | locked
  slotOffset: { type: Number, default: null },
  // Sent late by the phone (it had no network when it heard the beacon): seconds between hearing and arriving here.
  delayedSeconds: { type: Number, default: null },
  // The student's first accepted check-in of that day (the arrival). Repeats later in the day are false.
  firstOfDay: { type: Boolean, default: false },
  simulated: { type: Boolean, default: false },
});
checkinSchema.index({ receivedAt: -1 });
checkinSchema.index({ studentId: 1, receivedAt: -1 });
checkinSchema.index({ roomId: 1, receivedAt: -1 });
export type CheckinDoc = InferSchemaType<typeof checkinSchema>;
export const Checkin = mongoose.model('Checkin', checkinSchema, 'checkins');

// --- every "I left the room" report the phones send (POST /exits) -------------
// Kept apart from check-ins so counts, gate health and signal figures stay check-ins only. Listed in the check-in log.
const exitSchema = new Schema({
  studentId: { type: String, required: true },
  roomId: { type: Number, default: null }, // the room of the stay it ended, else the room the phone named
  observedAt: { type: Date, default: null }, // when the phone last heard the room (its own clock)
  receivedAt: { type: Date, required: true },
  // left: ended the stay · already_left: the stay was already ended · back_in_room: a later check-in had already
  // continued the stay (the exit arrived late) · not_checked_in: no stay that day
  outcome: { type: String, required: true },
  leftAt: { type: Date, default: null }, // where the stay ends now (left, already_left)
  platform: { type: String, default: '' },
  deviceModel: { type: String, default: '' },
  appVersion: { type: String, default: '' },
});
exitSchema.index({ receivedAt: -1 });
exitSchema.index({ studentId: 1, receivedAt: -1 });
export const Exit = mongoose.model('Exit', exitSchema, 'exits');

// --- one row per student per day -------------------------------------------
const attendanceSchema = new Schema(
  {
    studentId: { type: String, required: true },
    date: { type: String, required: true }, // YYYY-MM-DD, Asia/Kolkata
    firstSeenAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
    firstRoomId: { type: Number, default: null },
    checkinCount: { type: Number, default: 0 },
    // The arrival check-in reached the server late (phone offline): seconds. Shown to staff as a flag.
    firstDelayedSeconds: { type: Number, default: null },
    // Time in the room: each stay runs from arriving to leaving (lib/presence.ts). Absent on days recorded before
    // stays existed: those days are judged on the arrival only.
    stays: {
      type: [
        {
          _id: false,
          from: { type: Date, required: true },
          to: { type: Date, required: true }, // last time the phone heard the beacon
          roomId: { type: Number, required: true },
          heartbeatS: { type: Number, default: 0 }, // the phone repeats its check-in this often while inside; 0: it cannot
          closed: { type: Boolean, default: false }, // the phone reported leaving
        },
      ],
      default: undefined,
    },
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
  // Student sessions: the registered phone this token was issued to (Student.device.id).
  deviceId: { type: String, default: null },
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
    // Class hours, and the share of them a student must be in the room. Below it the day counts as "partial".
    startsAt: { type: String, default: '09:00' }, // HH:MM
    endsAt: { type: String, default: '17:00' }, // HH:MM
    minPresencePercent: { type: Number, default: 75 }, // 0 turns the rule off
    workingDays: { type: [Number], default: [0, 1, 2, 3, 4, 5, 6] },
  },
  { timestamps: true },
);
export type SettingsDoc = InferSchemaType<typeof settingsSchema>;
export const Settings = mongoose.model('Settings', settingsSchema, 'settings');
