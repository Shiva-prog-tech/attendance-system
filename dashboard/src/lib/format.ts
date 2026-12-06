// All times are shown in the centre's time zone, whatever the viewer's computer is set to.
export const TZ = 'Asia/Kolkata';

const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });
const timeSecFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
const clean = (s: string) => s.replace(/ | /g, ' ').toLowerCase();

export const fmtTime = (iso: string) => clean(timeFmt.format(new Date(iso)));
export const fmtTimeSec = (iso: string) => clean(timeSecFmt.format(new Date(iso)));

/** "09:15" -> "9:15 am" */
export function fmtHHMM(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

const keyDate = (key: string) => new Date(`${key}T12:00:00+05:30`);

export const fmtDateLong = (key: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(keyDate(key));
export const fmtDate = (key: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(keyDate(key));
export const fmtDayMonth = (key: string) => new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' }).format(keyDate(key));
export const weekdayShort = (key: string) => new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short' }).format(keyDate(key));
export const dayOfMonth = (key: string) => Number(key.slice(8, 10));

/** Monday = 0 ... Sunday = 6 (for calendar grids) */
export const mondayIndex = (key: string) => (keyDate(key).getUTCDay() + 6) % 7;

export function addDays(key: string, n: number): string {
  const [y = 1970, m = 1, d = 1] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function todayKey(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function relative(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export const pct = (rate: number | null | undefined) => (rate == null ? '–' : `${Math.round(rate * 100)}%`);

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

export function greeting(): string {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hour12: false }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
