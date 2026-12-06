import { config } from '../config.js';

// Calendar helpers in the POC's single time zone (Asia/Kolkata, no daylight saving).

const dateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: config.timeZone,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: config.timeZone, weekday: 'short' });
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** YYYY-MM-DD of an instant, in the POC time zone. */
export const dateKey = (d: Date): string => dateFmt.format(d);

/** Minutes since local midnight of an instant. */
export function minutesOfDay(d: Date): number {
  const [h, m] = timeFmt.format(d).split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** 0 = Sunday ... 6 = Saturday, in the POC time zone. */
export const weekday = (d: Date): number => WEEKDAYS.indexOf(weekdayFmt.format(d));

export function weekdayOfKey(key: string): number {
  return new Date(`${key}T12:00:00Z`).getUTCDay();
}

export const isDateKey = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export function parseHHMM(s: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!match) throw new Error(`invalid time ${s}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export const formatHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export function addDays(key: string, days: number): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = from; k <= to && out.length < 400; k = addDays(k, 1)) out.push(k);
  return out;
}

/** The instant at local time `minutes` on `key`. */
export function instantAt(key: string, minutes: number, seconds = 0): Date {
  return new Date(`${key}T${formatHHMM(minutes)}:${String(seconds).padStart(2, '0')}${config.utcOffset}`);
}

export function dayBounds(key: string): { start: Date; end: Date } {
  return { start: instantAt(key, 0), end: instantAt(addDays(key, 1), 0) };
}
