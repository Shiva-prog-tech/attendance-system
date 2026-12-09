// Settings come from the environment (server/.env is loaded if present). Defaults suit a laptop demo.
try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch {
  // no .env: defaults below
}

const isProduction = process.env.NODE_ENV === 'production';
// The address phones and browsers use when this runs on a real server, e.g. https://attendance.example.com
const publicUrl = (process.env.PUBLIC_URL ?? '').trim().replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '0.0.0.0',
  mongoUrl: process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/ims_attendance_poc',
  adminEmail: (process.env.ADMIN_EMAIL ?? 'admin@ims.local').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD ?? 'admin123',
  // The POC uses one fixed zone for "today" and class times. India has no daylight saving.
  timeZone: 'Asia/Kolkata',
  utcOffset: '+05:30',
  studentSessionDays: 30,
  adminSessionHours: 12,
  // Lockout after repeated wrong codes (docs/05: 5 failures in 30 min -> 30 min lock)
  maxFailures: 5,
  failureWindowMs: 30 * 60 * 1000,
  lockMs: 30 * 60 * 1000,
  // A phone that heard the beacon but had no network keeps the check-in and sends it later, marked delayed.
  // The server accepts it if the code matches the time the phone heard it, at most this many minutes ago.
  // 0 turns late check-ins off (then a code is only accepted within about a minute, as before).
  lateCheckinMinutes: Math.min(30, Math.max(0, Number(process.env.LATE_CHECKIN_MINUTES ?? 10) || 0)),
  // While a phone is in the room it checks in again this often, so the server knows the student is still there.
  // No check-in for twice this (plus a minute) and the student counts as gone since the last one (lib/presence.ts).
  heartbeatSeconds: Math.min(900, Math.max(60, Number(process.env.HEARTBEAT_SECONDS ?? 300) || 300)),
  // A phone checks in only after hearing the beacon this long without a break: walking past the door is not enough.
  dwellSeconds: Math.min(300, Math.max(0, Number(process.env.DWELL_SECONDS ?? 30) || 0)),
  // Check-ins from older apps are refused (426 update_app). 0.1.5 judges the signal on a 10-second median; older
  // apps sent single readings, so one stray strong reading in the corridor could check a student in.
  minAppVersion: (process.env.MIN_APP_VERSION ?? '0.1.5').trim(),
  // Enables the "Simulate arrivals" demo button and API. On by default on a laptop, off in production.
  demoMode: process.env.DEMO_MODE ? process.env.DEMO_MODE === 'true' : !isProduction,
  isProduction,
  publicUrl,
  // Campus iBeacon UUID the phone app listens for (app.json extra.defaultBeaconUuid). Sync writes it to each beacon.
  beaconUuid: (process.env.BEACON_UUID ?? '5E14B56C-C1CC-4E39-AD27-7569A20C3348').toUpperCase(),
  // Optional: the beacon signing key as 64 hex characters. Unset: made once and kept in the database
  // (collection server_secrets). Set it when the server moves to a new database, so beacons keep trusting it.
  beaconSigningKey: (process.env.BEACON_SIGNING_KEY ?? '').trim(),
  // Staff cookie marked Secure only when the site is served over HTTPS (else browsers would drop it on http).
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : publicUrl.startsWith('https://'),
};
