// Contract between JS and the native ImsBeacon module (Swift + Kotlin).
// Keep in sync with ios/BeaconController.swift and android/.../BeaconController.kt.
// Spec: docs/04-mobile-app.md §3.

export type LocationAuth = 'always' | 'whenInUse' | 'denied' | 'restricted' | 'notDetermined';
export type BluetoothState = 'on' | 'off' | 'unauthorized' | 'unsupported' | 'unknown' | 'notDetermined';
export type RegionState = 'inside' | 'outside' | 'unknown';
export type ScanPermission = 'granted' | 'denied' | 'notApplicable';
export type CheckinTrigger = 'enter' | 'ranging' | 'manual';
export type LogType = 'ENTER' | 'EXIT' | 'STATE' | 'RANGE' | 'CHECKIN' | 'ERROR' | 'SYSTEM';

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
  /** Readings weaker than this RSSI are ignored. -100 disables the filter. */
  minRssi: number;
  androidNotificationTitle: string;
  androidNotificationText: string;
};

export type BeaconReading = {
  room: number; // iBeacon major
  code: number; // iBeacon minor (rotating code)
  rssi: number;
  seenAt: string; // ISO-8601
};

export type CheckinResult = {
  room: number;
  code: number;
  rssi: number;
  trigger: CheckinTrigger;
  accepted: boolean;
  /** Server reason (`ok`, `invalid_code`, `unknown_room`, `room_inactive`, `locked`), or a client one
   *  (`network_error`, `unauthorized`, `http_<status>`, `bad_response`, `mock`). */
  reason: string;
  httpStatus: number; // 0 for mock or network errors
  latencyMs: number;
  at: string; // ISO-8601, when the reply arrived
  mock: boolean;
  message: string | null;
  lockedUntil: string | null;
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
