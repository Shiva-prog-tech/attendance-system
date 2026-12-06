// Shapes returned by the POC server (server/src/services/attendance.ts and routes/admin.ts).

export type Status = 'present' | 'late' | 'absent' | 'excused' | 'pending' | 'off';
export type ManualStatus = 'present' | 'absent' | 'excused';
export type Source = 'manual' | 'beacon' | 'auto';

export interface Tally {
  total: number;
  present: number;
  late: number;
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
  workingDays: number[];
}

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
  keyIssued: boolean;
  lastCheckinAt: string | null;
  checkinsToday: number;
}

export interface NewKey {
  roomId: number;
  keyHex: string;
  keyFingerprint: string;
  provisionCommand: string;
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
  };
  stats: Tally;
  history: { date: string; status: Status; source: Source; firstSeenAt: string | null; gate: string | null; manualNote: string }[];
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
  student: { studentId: string; name: string; program: string } | null;
  gate: { roomId: number; name: string } | null;
}
export interface ChangeEvent {
  type: 'change';
  what: 'attendance' | 'students' | 'gates' | 'settings';
}
export type LiveEvent = CheckinEvent | ChangeEvent;
