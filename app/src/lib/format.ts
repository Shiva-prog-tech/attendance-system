// Pure formatting helpers.
import type { LogEntry } from '../../modules/ims-beacon/src/ImsBeacon.types';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Local wall-clock time with milliseconds, e.g. 09:00:04.512 (what testers compare against). */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${formatClock(iso)}`;
}

export function formatAgo(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '—';
  const s = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/** Whether a reading counts for its room, for the home screen. */
export function rangeLabel(reading: { inRange?: boolean; minRssi?: number }): string | null {
  if (reading.inRange === undefined) return null;
  const limit = reading.minRssi === undefined || reading.minRssi <= -100 ? null : `${reading.minRssi} dBm`;
  if (reading.inRange) return limit ? `Yes (room needs ${limit})` : 'Yes (no limit for this room)';
  return limit ? `No: room needs ${limit} or stronger` : 'No: still measuring';
}

/** Rough RSSI bands for testers; the real threshold is tuned per room (test plan #5). */
export function rssiLabel(rssi: number): string {
  if (rssi >= -60) return 'strong';
  if (rssi >= -75) return 'good';
  if (rssi >= -88) return 'weak';
  return 'very weak';
}

const REASONS: Record<string, string> = {
  ok: 'Accepted',
  mock: 'Accepted (mock, not sent)',
  invalid_code: 'Wrong or expired code',
  too_late: 'Sent too late (over 10 min without network)',
  weak_signal: 'Signal too weak: go inside the room',
  update_app: 'Update the app: this version can no longer check in',
  unknown_room: 'Unknown room',
  room_inactive: 'Room is inactive',
  locked: 'Locked: too many wrong codes',
  unauthorized: 'Not signed in / session expired',
  network_error: 'Network error',
  bad_response: 'Unreadable server reply',
  malformed: 'Rejected as malformed',
};

export function reasonLabel(reason: string): string {
  if (REASONS[reason]) return REASONS[reason];
  if (reason.startsWith('http_')) return `Server error (HTTP ${reason.slice(5)})`;
  return reason;
}

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Debug log → CSV, oldest first, for the test-plan results sheet (docs/06-test-plan-and-rollout.md). */
export function logToCsv(entries: LogEntry[], meta: { device: string; os: string; app: string; user: string }): string {
  const header = ['timestamp_utc', 'local_time', 'type', 'message', 'room', 'code', 'rssi', 'accepted', 'reason', 'latency_ms', 'trigger', 'data', 'device', 'os', 'app_version', 'user'];
  const rows = [...entries].reverse().map((e) => {
    const d = (e.data ?? {}) as Record<string, unknown>;
    return [
      e.ts, formatClock(e.ts), e.type, e.message,
      d.room ?? '', d.code ?? '', d.rssi ?? '', d.accepted ?? '', d.reason ?? '', d.latencyMs ?? '', d.trigger ?? '',
      e.data ?? '', meta.device, meta.os, meta.app, meta.user,
    ].map(csvCell).join(',');
  });
  return [header.join(','), ...rows].join('\n') + '\n';
}
