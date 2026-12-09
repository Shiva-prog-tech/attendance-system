// Shapes returned by the POC server (server/src/services/attendance.ts and routes/admin.ts).

export type Status = 'present' | 'late' | 'partial' | 'absent' | 'excused' | 'pending' | 'off';
export type ManualStatus = 'present' | 'absent' | 'excused';
export type Source = 'manual' | 'beacon' | 'auto';

export interface Tally {
  total: number;
  present: number;
  late: number;
  /** came in, but was in the room for less than the minimum time */
  partial: number;
  absent: number;
  excused: number;
  pending: number;
  off: number;
  rate: number | null;
}

export interface Settings {
  schoolName: string;
  onTimeUntil: string;
  absentAfter: string;
  /** class hours (HH:MM): time in the room is counted between them */
  startsAt: string;
  endsAt: string;
  /** share of class hours a student must be in the room; below it the day is partial. 0: no minimum */
  minPresencePercent: number;
  workingDays: number[];
}

/** One stretch in the room, from arriving to leaving (or now). */
export interface StayView {
  from: string;
  to: string;
  ongoing: boolean;
  roomId: number;
  room: string;
  /** the phone reported leaving (else: it stopped checking in) */
  reportedExit: boolean;
}

/** Time in the room for a day. null on days recorded before this was tracked. */
export interface Presence {
  minutes: number;
  requiredMinutes: number;
  inRoom: boolean;
  leftAt: string | null;
  room: string | null;
  stays: StayView[];
}

/** offline_arrival: the arrival reached the server late (the phone had no connection). */
export type DayFlag = 'offline_arrival';

export interface DayRow {
  studentId: string;
  name: string;
  program: string;
  status: Status;
  source: Source;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  gate: { roomId: number; name: string } | null;
  checkinCount: number;
  presence: Presence | null;
  flags: DayFlag[];
  manualNote: string;
  manualBy: string;
}

export interface Bin {
  start: string;
  end: string;
  count: number;
  late: boolean;
  /** everyone who came after the absent cut-off, in one column */
  later?: boolean;
}

export interface GateToday {
  roomId: number;
  name: string;
  kind: 'gate' | 'classroom';
  active: boolean;
  checkinsToday: number;
  lastCheckinAt: string | null;
  /** students whose phone is in this room now (today only) */
  inRoomNow: number;
  health: GateHealth | null;
}

/** Why staff should look at a gate. */
export interface GateHealth {
  problem: 'no_beacon' | 'wrong_codes' | 'silent';
  message: string;
}

/** A student tried to sign in on a phone that is not their registered one. */
export interface PhoneRequest {
  studentId: string;
  name: string;
  model: string;
  at: string | null;
  /** the phone is registered to this other student */
  takenBy: string | null;
}

export interface DayView {
  date: string;
  today: string;
  isToday: boolean;
  now: string;
  settings: Settings;
  totals: Tally;
  bins: Bin[];
  binSize: number;
  recentArrivals: DayRow[];
  rows: DayRow[];
  rejectedCheckins: number;
  phoneRequests: PhoneRequest[];
  inRoomNow: number;
  gates: GateToday[];
}

export interface Me {
  email: string;
  demoMode: boolean;
}

export interface AccessCheck {
  id: 'network' | 'forward' | 'firewall';
  ok: boolean;
  title: string;
  detail: string;
}

/** Can a student's phone reach this server? (GET /v1/admin/phone-access) */
export interface PhoneAccess {
  address: string | null;
  url: string | null;
  testUrl: string | null;
  adapter: string | null;
  environment: 'public' | 'wsl-nat' | 'wsl-mirrored' | 'direct';
  ready: boolean | null;
  checks: AccessCheck[];
  emulatorAddress: string;
  checkedAt: string;
}

/** How far a fresh setup has come (GET /v1/admin/setup). */
export interface Setup {
  students: number;
  gates: { roomId: number; name: string; keyIssued: boolean; lastCheckinAt: string | null }[];
  firstCheckin: { studentId: string; roomId: number; at: string } | null;
  phone: PhoneAccess;
}

export interface PublicInfo {
  schoolName: string;
  demoMode: boolean;
  demoLogin: { email: string; password: string } | null;
}

export interface Gate {
  roomId: number;
  name: string;
  kind: 'gate' | 'classroom';
  location: string;
  active: boolean;
  keyFingerprint: string;
  /** A beacon has confirmed this gate's key (Bluetooth Sync). */
  keyIssued: boolean;
  beacon: GateBeacon | null;
  lastCheckinAt: string | null;
  checkinsToday: number;
  inRoomNow: number;
  health: GateHealth | null;
  /** weakest signal accepted from phones (dBm); null: any */
  minRssi: number | null;
  /** beacon transmit power written at the next Sync (dBm); null: keep the beacon's */
  txPower: number | null;
  /** signal of accepted check-ins, last 7 days */
  signal: { count: number; weakest: number; p10: number; median: number; strongest: number } | null;
}

/** The ESP32 that broadcasts for a gate, as it reported itself at its last Sync. */
export interface GateBeacon {
  deviceId: string;
  name: string; // IMS-7F3A
  firmware: string;
  syncedAt: string | null;
  clockOffsetMs: number | null; // beacon clock minus server clock at the end of the Sync
  rtc: boolean; // battery clock module fitted
}

/** What the beacon said about itself (INFO), as the server read it. */
export interface BeaconSummary {
  deviceId: string;
  name: string;
  state: 'needs-sync' | 'waiting-for-time' | 'advertising';
  firmware: string;
  room: number | null;
  keyFingerprint: string | null;
  claimed: boolean;
  rtc: boolean;
  clockValid: boolean;
  clockSource: string;
}

export interface SyncPrepared {
  syncId: string;
  package: string;
  beacon: BeaconSummary;
}

export interface SyncConfirmed {
  roomId: number;
  gate: string;
  beacon: GateBeacon;
  keyFingerprint: string;
}

export interface StudentProfile {
  student: {
    studentId: string;
    name: string;
    program: string;
    email: string;
    active: boolean;
    enrolledOn: string;
    lockedUntil: string | null;
    lastDevice: { platform?: string; model?: string; osVersion?: string; appVersion?: string; seenAt?: string | null } | null;
    /** the registered phone: the only one this student can sign in on */
    phone: { platform: string; model: string; since: string | null } | null;
    /** another phone tried to sign in and waits for staff */
    phoneRequest: { platform: string; model: string; at: string | null; takenBy: { studentId: string; name: string | null } | null } | null;
  };
  stats: Tally;
  history: {
    date: string;
    status: Status;
    source: Source;
    firstSeenAt: string | null;
    gate: string | null;
    presence: Presence | null;
    flags: DayFlag[];
    manualNote: string;
  }[];
  checkins: {
    id: string;
    at: string;
    gate: string;
    roomId: number;
    accepted: boolean;
    reason: string;
    rssi: number | null;
    platform: string;
    deviceModel: string;
    simulated: boolean;
    firstOfDay: boolean;
    delayedSeconds: number | null;
  }[];
}

export interface Report {
  from: string;
  to: string;
  days: (Tally & { date: string })[];
  students: (Tally & { studentId: string; name: string; program: string })[];
  overall: Tally;
}

export interface CheckinEvent {
  type: 'checkin';
  id: string;
  at: string;
  accepted: boolean;
  reason: string;
  simulated: boolean;
  firstToday: boolean;
  status: Status | null;
  /** Sent late by the phone (no network when it heard the beacon), in seconds. */
  delayedSeconds?: number | null;
  student: { studentId: string; name: string; program: string } | null;
  gate: { roomId: number; name: string } | null;
}

/** GET /v1/admin/checkins: every check-in of a day, newest first, with the leaving. */
export interface CheckinLogItem {
  /** checkin: a check-in · exit: the phone said it left · gone: the check-ins stopped, the server counts the student gone */
  kind: 'checkin' | 'exit' | 'gone';
  id: string;
  at: string;
  observedAt: string | null;
  studentId: string;
  name: string;
  roomId: number;
  gate: string;
  accepted: boolean;
  reason: string;
  /** The student's first accepted check-in of the day (the arrival). */
  firstOfDay: boolean;
  delayedSeconds: number | null;
  rssi: number | null;
  trigger: string;
  platform: string;
  deviceModel: string;
  appVersion: string;
  simulated: boolean;
  /** exit and gone: where the stay ends. */
  leftAt: string | null;
}
export interface CheckinLog {
  date: string;
  /** Check-ins only (exits not included). */
  total: number;
  accepted: number;
  refused: number;
  /** Exit reports plus stays ended because the check-ins stopped. */
  exits: number;
  hasMore: boolean;
  items: CheckinLogItem[];
}
/** A phone reported leaving the room. Only outcome 'left' ended a stay; the others are listed in the log only. */
export interface ExitEvent {
  type: 'exit';
  id: string;
  at: string;
  outcome: 'left' | 'already_left' | 'back_in_room' | 'not_checked_in';
  leftAt: string | null;
  status: Status | null;
  student: { studentId: string; name: string; program: string };
  gate: { roomId: number; name: string } | null;
}
export interface ChangeEvent {
  type: 'change';
  what: 'attendance' | 'students' | 'gates' | 'settings';
}
export type LiveEvent = CheckinEvent | ExitEvent | ChangeEvent;
