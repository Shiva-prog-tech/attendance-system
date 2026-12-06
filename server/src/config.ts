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
  // Enables the "Simulate arrivals" demo button and API. On by default on a laptop, off in production.
  demoMode: process.env.DEMO_MODE ? process.env.DEMO_MODE === 'true' : !isProduction,
  isProduction,
  publicUrl,
  // Staff cookie marked Secure only when the site is served over HTTPS (else browsers would drop it on http).
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : publicUrl.startsWith('https://'),
};
