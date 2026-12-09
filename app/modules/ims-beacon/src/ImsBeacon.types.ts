// Contract between JS and the native ImsBeacon module (Swift + Kotlin).
// Keep in sync with ios/BeaconController.swift and android/.../BeaconController.kt.
// Spec: docs/04-mobile-app.md §3.

export type LocationAuth = 'always' | 'whenInUse' | 'denied' | 'restricted' | 'notDetermined';
export type BluetoothState = 'on' | 'off' | 'unauthorized' | 'unsupported' | 'unknown' | 'notDetermined';
export type RegionState = 'inside' | 'outside' | 'unknown';
export type ScanPermission = 'granted' | 'denied' | 'notApplicable';
export type CheckinTrigger = 'enter' | 'ranging' | 'manual';
export type LogType = 'ENTER' | 'EXIT' | 'STATE' | 'RANGE' | 'CHECKIN' | 'ERROR' | 'SYSTEM';

/**
 * Detection rules set by the server, so a student cannot loosen them in the app. From sign-in, GET {base}/policy and
 * every check-in reply (the native code keeps the newest).
 */
export type DetectionPolicy = {
  /** Check in again this often while in the room (seconds), so the server knows the student is still there. */
  heartbeatSeconds: number;
  /** Hear the beacon this long before the first check-in of a visit (seconds): walking past is not enough. */
  dwellSeconds: number;
  /** No check-in for this long and the server counts the student as gone (seconds). */
  stayGapSeconds: number;
  /** Room (iBeacon major, as a string) → weakest accepted RSSI. Rooms without a limit are left out. */
  roomMinRssi: Record<string, number>;
};

/** Literal value of `apiBaseUrl` that disables HTTP and records simulated replies. */
export const MOCK_API_BASE_URL = 'mock';

export type BeaconConfig = {
  /** Campus-wide iBeacon UUID (one monitored region). */
  uuid: string;
  /** e.g. https://<crm-api>/api/v1/beacon, or MOCK_API_BASE_URL. Check-ins go to `${apiBaseUrl}/checkins`. */
  apiBaseUrl: string;
  /** Sent with every check-in, e.g. { Authorization: 'Bearer …' }. Stored in the Keychain / app-private storage. */
  headers: Record<string, string>;
  /** Sent as `user` (spec payload). The server takes identity from the token, not from this. */
  userId: string;
  /** No new post for a room within this many seconds after an accepted check-in. */
  cooldownSeconds: number;
  /** Readings weaker than this RSSI are ignored. -100 disables the filter. Rooms may require more (policy). */
  minRssi: number;
  /** The server's rules; null before the first sign-in with a server that sends them. */
  policy?: DetectionPolicy | null;
  androidNotificationTitle: string;
  androidNotificationText: string;
};

export type BeaconReading = {
  room: number; // iBeacon major
  code: number; // iBeacon minor (rotating code)
  /** Median over the last 10 seconds (single readings jump by 10 dB); the latest reading while there are fewer than 3. */
  rssi: number;
  /** This scan's reading. */
  latestRssi?: number;
  /** Readings in the 10-second window. */
  samples?: number;
  /** Weakest median that counts for this room (the server's limit, or the app setting). */
  minRssi?: number;
  /** The median reaches minRssi: this room can check the student in. False: heard, shown, not used. */
  inRange?: boolean;
  seenAt: string; // ISO-8601
};

export type CheckinResult = {
  room: number;
  code: number;
  rssi: number;
  trigger: CheckinTrigger;
  accepted: boolean;
  /** Server reason (`ok`, `invalid_code`, `too_late`, `weak_signal`, `unknown_room`, `room_inactive`, `locked`), or a client one
   *  (`network_error`, `unauthorized`, `http_<status>`, `bad_response`, `mock`). */
  reason: string;
  httpStatus: number; // 0 for mock or network errors
  latencyMs: number;
  at: string; // ISO-8601, when the reply arrived
  mock: boolean;
  message: string | null;
  lockedUntil: string | null;
  /** Not delivered (no network or a server error): the phone keeps it and sends it again, marked delayed. */
  queued?: boolean;
  /** ISO-8601: the phone gives up on the kept check-in after this (the server accepts late ones for 10 minutes). */
  retryUntil?: string | null;
  /** This reply is for a kept check-in sent again later. */
  delayed?: boolean;
};

export type BeaconStatus = {
  platform: 'ios' | 'android';
  /** uuid, apiBaseUrl and userId are set. */
  configured: boolean;
  /** start() was called and stop() was not (persisted). */
  enabled: boolean;
  /** The OS is actually monitoring the region right now. */
  monitoring: boolean;
  regionState: RegionState;
  bluetooth: BluetoothState;
  location: LocationAuth;
  /** iOS: full accuracy. Android: ACCESS_FINE_LOCATION. Beacons are invisible without it. */
  preciseLocation: boolean;
  /** Android 12+: BLUETOOTH_SCAN. */
  scanPermission: ScanPermission;
  lastBeacon: BeaconReading | null;
  lastCheckin: CheckinResult | null;
  lockedUntil: string | null;
  /** Check-ins heard but not delivered yet, waiting for the network. */
  pendingCheckins?: number;
  /** Android: the Location switch in quick settings. Off hides every beacon from the app. iOS: not reported. */
  locationServices?: boolean;
  /** Android: battery optimisation is off for the app, so it keeps detecting while closed. iOS: not reported. */
  batteryUnrestricted?: boolean;
};

export type LogEntry = {
  id: string;
  ts: string; // ISO-8601 with milliseconds
  type: LogType;
  message: string;
  data?: Record<string, unknown> | null;
};

export type ImsBeaconModuleEvents = {
  onLog: (entry: LogEntry) => void;
  onBeacon: (reading: BeaconReading) => void;
  onCheckin: (result: CheckinResult) => void;
  onStatus: (status: BeaconStatus) => void;
};
