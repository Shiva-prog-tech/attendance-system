import type { BeaconStatus } from '../../../modules/ims-beacon/src/ImsBeacon.types';
import { findProblems, notifiableProblems, type PermissionSnapshot } from '../problems';

const okStatus: BeaconStatus = {
  platform: 'android',
  configured: true,
  enabled: true,
  monitoring: true,
  regionState: 'outside',
  bluetooth: 'on',
  location: 'always',
  preciseLocation: true,
  scanPermission: 'granted',
  lastBeacon: null,
  lastCheckin: null,
  lockedUntil: null,
};

const okPerms: PermissionSnapshot = {
  locationForeground: 'granted',
  locationBackground: 'granted',
  preciseLocation: true,
  bluetoothScan: 'granted',
  bluetoothStatus: 'notApplicable',
  notifications: 'granted',
  backgroundRunning: 'granted',
};

const ids = (status: BeaconStatus | null, perms: PermissionSnapshot | null, platform: 'ios' | 'android' = 'android') =>
  findProblems(status, perms, platform).map((p) => p.id);

describe('findProblems', () => {
  it('reports nothing when everything is fine', () => {
    expect(ids(okStatus, okPerms)).toEqual([]);
  });

  it('flags Bluetooth off as blocking and notifiable (test plan #6)', () => {
    const problems = findProblems({ ...okStatus, bluetooth: 'off' }, okPerms, 'android');
    expect(problems.map((p) => p.id)).toEqual(['bluetooth-off']);
    expect(notifiableProblems(problems).map((p) => p.id)).toEqual(['bluetooth-off']);
  });

  it('asks for "Always" only after foreground location is granted', () => {
    expect(ids(okStatus, { ...okPerms, locationForeground: 'denied', locationBackground: 'denied' })).toEqual(['location-missing']);
    expect(ids(okStatus, { ...okPerms, locationBackground: 'denied' })).toEqual(['location-not-always']);
  });

  it('uses the platform wording for background location', () => {
    const ios = findProblems(okStatus, { ...okPerms, locationBackground: 'denied' }, 'ios');
    expect(ios[0]?.title).toContain('"Always"');
    const android = findProblems(okStatus, { ...okPerms, locationBackground: 'denied' }, 'android');
    expect(android[0]?.title).toContain('"Allow all the time"');
  });

  it('flags approximate location', () => {
    expect(ids(okStatus, { ...okPerms, preciseLocation: false })).toEqual(['precise-off']);
  });

  it('flags missing Nearby devices on Android only', () => {
    expect(ids(okStatus, { ...okPerms, bluetoothScan: 'denied' }, 'android')).toEqual(['scan-missing']);
    expect(ids(okStatus, { ...okPerms, bluetoothScan: 'notApplicable' }, 'android')).toEqual([]);
  });

  it('treats notifications as blocking on Android (foreground service) but a warning on iOS', () => {
    const android = findProblems(okStatus, { ...okPerms, notifications: 'denied' }, 'android');
    const ios = findProblems(okStatus, { ...okPerms, notifications: 'denied' }, 'ios');
    expect(android[0]?.severity).toBe('blocking');
    expect(ios[0]?.severity).toBe('warning');
    expect(notifiableProblems(android)).toEqual([]); // cannot notify about notifications being off
  });

  it('flags the Location switch being off as blocking (the native code notifies, not JS)', () => {
    const problems = findProblems({ ...okStatus, locationServices: false }, okPerms, 'android');
    expect(problems.map((p) => p.id)).toEqual(['location-off']);
    expect(problems[0]?.severity).toBe('blocking');
    expect(notifiableProblems(problems)).toEqual([]);
    expect(ids({ ...okStatus, locationServices: true }, okPerms)).toEqual([]);
    expect(ids(okStatus, okPerms, 'ios')).toEqual([]); // iOS does not report the switch
  });

  it('warns (without a notification) when battery saving may stop the app on Android', () => {
    const problems = findProblems(okStatus, { ...okPerms, backgroundRunning: 'denied' }, 'android');
    expect(problems.map((p) => p.id)).toEqual(['battery-optimised']);
    expect(problems[0]?.severity).toBe('warning');
    expect(notifiableProblems(problems)).toEqual([]);
    expect(ids(okStatus, { ...okPerms, backgroundRunning: 'notApplicable' }, 'android')).toEqual([]);
    expect(ids(okStatus, { ...okPerms, backgroundRunning: 'denied' }, 'ios')).toEqual([]);
  });

  it('reports stopped detection, expired session and lockout', () => {
    const now = new Date('2026-12-05T09:00:00Z');
    const status: BeaconStatus = {
      ...okStatus,
      enabled: false,
      lockedUntil: '2026-12-05T09:30:00.000Z',
      lastCheckin: {
        room: 4660, code: 1, rssi: -60, trigger: 'enter', accepted: false, reason: 'unauthorized',
        httpStatus: 401, latencyMs: 80, at: '2026-12-05T08:59:00.000Z', mock: false, message: null, lockedUntil: null,
      },
    };
    expect(findProblems(status, okPerms, 'android', now).map((p) => p.id)).toEqual(['detection-stopped', 'session-expired', 'locked']);
    expect(findProblems(status, okPerms, 'android', new Date('2026-12-05T09:31:00Z')).map((p) => p.id)).not.toContain('locked');
  });
});
