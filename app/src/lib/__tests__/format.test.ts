import type { LogEntry } from '../../../modules/ims-beacon/src/ImsBeacon.types';
import { formatAgo, logToCsv, rangeLabel, reasonLabel, rssiLabel } from '../format';

describe('formatAgo', () => {
  const now = new Date('2026-12-05T09:00:00Z');
  it.each([
    ['2026-12-05T08:59:58Z', '2 s ago'],
    ['2026-12-05T08:58:00Z', '2 min ago'],
    ['2026-12-05T07:30:00Z', '1 h 30 min ago'],
    ['2026-12-03T09:00:00Z', '2 d ago'],
    [null, '—'],
    ['garbage', '—'],
  ])('%s → %s', (iso, expected) => {
    expect(formatAgo(iso, now)).toBe(expected);
  });
});

describe('labels', () => {
  it('maps server and client reasons', () => {
    expect(reasonLabel('ok')).toBe('Accepted');
    expect(reasonLabel('invalid_code')).toBe('Wrong or expired code');
    expect(reasonLabel('http_503')).toBe('Server error (HTTP 503)');
    expect(reasonLabel('something_new')).toBe('something_new');
  });

  it('says whether a reading counts for its room', () => {
    expect(rangeLabel({})).toBeNull();
    expect(rangeLabel({ inRange: true, minRssi: -80 })).toBe('Yes (room needs -80 dBm)');
    expect(rangeLabel({ inRange: true, minRssi: -100 })).toBe('Yes (no limit for this room)');
    expect(rangeLabel({ inRange: false, minRssi: -75 })).toBe('No: room needs -75 dBm or stronger');
    expect(rangeLabel({ inRange: false, minRssi: -100 })).toBe('No: still measuring');
    expect(reasonLabel('update_app')).toMatch(/Update the app/);
  });

  it('bands RSSI', () => {
    expect(rssiLabel(-55)).toBe('strong');
    expect(rssiLabel(-70)).toBe('good');
    expect(rssiLabel(-85)).toBe('weak');
    expect(rssiLabel(-95)).toBe('very weak');
  });
});

describe('logToCsv', () => {
  const entries: LogEntry[] = [
    // newest first, as the native module returns them
    {
      id: '2', ts: '2026-12-05T03:30:05.100Z', type: 'CHECKIN', message: 'Accepted · room 4660',
      data: { room: 4660, code: 25759, rssi: -63, accepted: true, reason: 'ok', latencyMs: 210, trigger: 'enter' },
    },
    { id: '1', ts: '2026-12-05T03:30:04.000Z', type: 'ENTER', message: 'Entered "beacon", region', data: null },
  ];
  const meta = { device: 'Google Pixel 9', os: 'android 16', app: '0.1.0', user: 'tester-07' };

  it('writes a header and rows oldest first', () => {
    const lines = logToCsv(entries, meta).trim().split('\n');
    expect(lines[0]).toMatch(/^timestamp_utc,local_time,type,message,room,code,rssi,accepted,reason,latency_ms,trigger,data,device,os,app_version,user$/);
    expect(lines[1]).toContain('2026-12-05T03:30:04.000Z');
    expect(lines[2]).toContain(',CHECKIN,');
    expect(lines[2]).toContain(',4660,25759,-63,true,ok,210,enter,');
  });

  it('quotes cells containing commas and quotes', () => {
    expect(logToCsv(entries, meta)).toContain('"Entered ""beacon"", region"');
  });
});
