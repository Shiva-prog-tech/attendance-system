// Pure session/settings logic (no React Native imports) so it can be unit-tested.
import { MOCK_API_BASE_URL, type BeaconConfig, type DetectionPolicy } from '../../modules/ims-beacon/src/ImsBeacon.types';

export type SessionMode = 'test' | 'mock';

export type Session = {
  mode: SessionMode;
  /** Tester ID in Phase 1 (imsPin in Phase 2). Sent as `user`; the server trusts the token instead. */
  userId: string;
  displayName: string;
  /** Base URL of the beacon API, or MOCK_API_BASE_URL. */
  apiBaseUrl: string;
  token: string | null;
  expiresAt: string | null;
  /** Detection rules from the server (signal limit per room, check-in interval). Missing from older servers. */
  policy?: DetectionPolicy | null;
};

/**
 * The server's policy reply ({ heartbeat_seconds, dwell_seconds, stay_gap_seconds, rooms: [{ room, min_rssi }] }) as the
 * app keeps it. null when the reply has none (an older server).
 */
export function parsePolicy(raw: unknown): DetectionPolicy | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as { heartbeat_seconds?: unknown; dwell_seconds?: unknown; stay_gap_seconds?: unknown; rooms?: unknown };
  const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0);
  const roomMinRssi: Record<string, number> = {};
  if (Array.isArray(p.rooms)) {
    for (const r of p.rooms as { room?: unknown; min_rssi?: unknown }[]) {
      if (typeof r?.room === 'number' && typeof r.min_rssi === 'number') roomMinRssi[String(r.room)] = Math.max(-127, Math.min(0, Math.round(r.min_rssi)));
    }
  }
  const heartbeatSeconds = int(p.heartbeat_seconds, 3600);
  if (!heartbeatSeconds) return null;
  return { heartbeatSeconds, dwellSeconds: int(p.dwell_seconds, 600), stayGapSeconds: int(p.stay_gap_seconds, 7200), roomMinRssi };
}

export function samePolicy(a: DetectionPolicy | null | undefined, b: DetectionPolicy | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export type Settings = {
  beaconUuid: string;
  cooldownSeconds: number;
  minRssi: number;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

/** Port of the POC server (server/). Added when the student types only the laptop's address. */
export const DEFAULT_SERVER_PORT = 4000;
export const BEACON_API_PATH = '/api/v1/beacon';

/**
 * Turns what a student types into the beacon API base URL. Accepts the bare address shown on the dashboard
 * ("192.168.1.40"), with a port ("192.168.1.40:4000"), the dashboard's own URL ("http://192.168.1.40:4000/settings")
 * or the full API URL. Without a scheme, a laptop on the local network (an IP address, a one-word name or a .local
 * name) means http:// on port 4000, as does http:// to an IP address with no port; any other name
 * ("attendance-system.vercel.app") is a hosted server and means https://.
 * Returns null when it cannot be a server address (empty, or a scheme other than http/https).
 * Parsed by hand: React Native's URL class does not implement hostname/port.
 */
export function normalizeBaseUrl(value: string): string | null {
  const v = value.trim();
  if (!v || /\s/.test(v)) return null;
  const scheme = v.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') return null;
  const m = (scheme ? v : `http://${v}`).match(/^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?(\/[^?#]*)?(?:[?#].*)?$/i);
  if (!m) return null;
  const host = m[2]!.toLowerCase();
  if (!host.replace(/[.\-[\]]/g, '')) return null;
  const isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const onLocalNetwork = isIPv4 || host.startsWith('[') || !host.includes('.') || host.endsWith('.local');
  const protocol = scheme ? m[1]!.toLowerCase() : onLocalNetwork ? 'http' : 'https';
  const port = m[3] ?? ((!scheme && onLocalNetwork) || (protocol === 'http' && isIPv4) ? String(DEFAULT_SERVER_PORT) : '');
  const path = (m[4] ?? '').replace(/\/+$/, '');
  const i = path.toLowerCase().indexOf(BEACON_API_PATH);
  const basePath = i >= 0 ? path.slice(0, i + BEACON_API_PATH.length) : BEACON_API_PATH;
  return `${protocol}://${host}${port ? `:${port}` : ''}${basePath}`;
}

/** "192.168.1.40:4000" from a base URL: what the student would open in the phone's browser to test. */
export function serverOrigin(apiBaseUrl: string): string {
  return apiBaseUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
}

/** localhost and friends mean "this phone", never the laptop running the server. */
export function isPhoneLocalHost(apiBaseUrl: string): boolean {
  const host = serverOrigin(apiBaseUrl).replace(/:\d+$/, '').toLowerCase();
  return host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || /^127\./.test(host);
}

export function isSessionExpired(session: Session, now: Date = new Date()): boolean {
  if (!session.expiresAt) return false;
  const expires = Date.parse(session.expiresAt);
  return Number.isFinite(expires) && expires <= now.getTime();
}

export function validateSettings(input: { beaconUuid: string; cooldownSeconds: string; minRssi: string }):
  | { ok: true; settings: Settings }
  | { ok: false; error: string } {
  const beaconUuid = input.beaconUuid.trim().toUpperCase();
  if (!isValidUuid(beaconUuid)) return { ok: false, error: 'Beacon UUID must look like 5E14B56C-C1CC-4E39-AD27-7569A20C3348.' };
  const cooldownSeconds = Number(input.cooldownSeconds);
  if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 86400) {
    return { ok: false, error: 'Cooldown must be a whole number of seconds between 0 and 86400.' };
  }
  const minRssi = Number(input.minRssi);
  if (!Number.isInteger(minRssi) || minRssi < -127 || minRssi > 0) {
    return { ok: false, error: 'Minimum RSSI must be a whole number between -127 and 0 (-100 turns the filter off).' };
  }
  return { ok: true, settings: { beaconUuid, cooldownSeconds, minRssi } };
}

/** What the native module needs to detect and post check-ins on its own. */
export function buildNativeConfig(session: Session, settings: Settings): BeaconConfig {
  const mock = session.mode === 'mock';
  return {
    uuid: settings.beaconUuid,
    apiBaseUrl: mock ? MOCK_API_BASE_URL : (normalizeBaseUrl(session.apiBaseUrl) ?? ''),
    headers: !mock && session.token ? { Authorization: `Bearer ${session.token}` } : {},
    userId: session.userId,
    // The server's check-in interval wins over the local setting: it decides when a student counts as gone.
    cooldownSeconds: !mock && session.policy ? session.policy.heartbeatSeconds : settings.cooldownSeconds,
    minRssi: settings.minRssi,
    policy: mock ? null : (session.policy ?? null),
    androidNotificationTitle: 'IMS Attendance',
    androidNotificationText: mock
      ? 'Detection-only test mode: nothing is sent to a server'
      : 'Looking for your classroom beacon',
  };
}

/** Sent on sign-out so the token is wiped from the native Keychain / storage. */
export function signedOutNativeConfig(settings: Settings): BeaconConfig {
  return {
    uuid: settings.beaconUuid,
    apiBaseUrl: '',
    headers: {},
    userId: '',
    cooldownSeconds: settings.cooldownSeconds,
    minRssi: settings.minRssi,
    policy: null,
    androidNotificationTitle: 'IMS Attendance',
    androidNotificationText: 'Signed out',
  };
}
