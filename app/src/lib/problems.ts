// Pure: turns native status + permission snapshot into the list of things the tester must fix.
import type { BeaconStatus } from '../../modules/ims-beacon/src/ImsBeacon.types';

export type PermState = 'granted' | 'denied' | 'blocked' | 'undetermined' | 'notApplicable';

export type PermissionSnapshot = {
  /** iOS "While Using" / Android foreground location. */
  locationForeground: PermState;
  /** iOS "Always" / Android "Allow all the time". */
  locationBackground: PermState;
  /** iOS full accuracy / Android ACCESS_FINE_LOCATION. */
  preciseLocation: boolean;
  /** Android 12+ BLUETOOTH_SCAN ("Nearby devices"). */
  bluetoothScan: PermState;
  /** iOS Core Bluetooth (only used to show whether Bluetooth is on). */
  bluetoothStatus: PermState;
  notifications: PermState;
  /** Android: battery optimisation off for the app (needed to keep detecting while it is closed). iOS: notApplicable. */
  backgroundRunning: PermState;
};

export type ProblemAction = 'permissions' | 'bluetooth' | 'location' | 'battery' | 'start' | 'signin' | 'none';

export type Problem = {
  id: string;
  title: string;
  detail: string;
  /** blocking: no check-in can happen. warning: degraded or informational. */
  severity: 'blocking' | 'warning';
  action: ProblemAction;
};

export function findProblems(
  status: BeaconStatus | null,
  perms: PermissionSnapshot | null,
  platform: 'ios' | 'android',
  now: Date = new Date(),
): Problem[] {
  const problems: Problem[] = [];
  const allTheTime = platform === 'ios' ? 'Always' : 'Allow all the time';

  if (status?.bluetooth === 'off') {
    problems.push({
      id: 'bluetooth-off',
      title: 'Bluetooth is off',
      detail: 'Turn Bluetooth on. Classroom beacons cannot be detected without it.',
      severity: 'blocking',
      action: 'bluetooth',
    });
  }

  if (status?.locationServices === false) {
    problems.push({
      id: 'location-off',
      title: 'Location is off',
      detail: 'Swipe down and turn on Location. Android hides classroom beacons from apps while Location is off.',
      severity: 'blocking',
      action: 'location',
    });
  }

  if (perms) {
    if (perms.locationForeground !== 'granted') {
      problems.push({
        id: 'location-missing',
        title: 'Location permission missing',
        detail: 'The phone reads classroom beacons through location services.',
        severity: 'blocking',
        action: 'permissions',
      });
    } else if (perms.locationBackground !== 'granted') {
      problems.push({
        id: 'location-not-always',
        title: `Location is not set to "${allTheTime}"`,
        detail: 'Without it, attendance is only detected while the app is open.',
        severity: 'blocking',
        action: 'permissions',
      });
    }
    if (perms.locationForeground === 'granted' && !perms.preciseLocation) {
      problems.push({
        id: 'precise-off',
        title: 'Precise location is off',
        detail: 'Beacons are invisible with approximate location. Turn on Precise Location for this app.',
        severity: 'blocking',
        action: 'permissions',
      });
    }
    if (platform === 'android' && perms.bluetoothScan !== 'granted' && perms.bluetoothScan !== 'notApplicable') {
      problems.push({
        id: 'scan-missing',
        title: 'Nearby devices permission missing',
        detail: 'Android needs it to scan for the classroom beacon.',
        severity: 'blocking',
        action: 'permissions',
      });
    }
    if (perms.notifications !== 'granted') {
      problems.push({
        id: 'notifications-off',
        title: 'Notifications are off',
        detail:
          platform === 'android'
            ? 'Android needs them for the "detection running" notification, and we use them to warn you about problems.'
            : 'We use them to warn you when Bluetooth is off or a permission is missing.',
        severity: platform === 'android' ? 'blocking' : 'warning',
        action: 'permissions',
      });
    }
    if (platform === 'android' && perms.backgroundRunning === 'denied') {
      problems.push({
        id: 'battery-optimised',
        title: 'Battery saving can stop attendance',
        detail: 'Android may stop the app while it is closed, and then you are not checked in. Tap Allow so it keeps running.',
        severity: 'warning',
        action: 'battery',
      });
    }
  }

  if (status) {
    if (!status.enabled) {
      problems.push({
        id: 'detection-stopped',
        title: 'Detection is stopped',
        detail: 'Start detection to check in automatically.',
        severity: 'blocking',
        action: 'start',
      });
    }
    if (status.lastCheckin?.reason === 'unauthorized') {
      problems.push({
        id: 'session-expired',
        title: 'Session expired',
        detail: 'The server rejected your sign-in. Sign out and sign in again.',
        severity: 'blocking',
        action: 'signin',
      });
    }
    if (status.lockedUntil && Date.parse(status.lockedUntil) > now.getTime()) {
      problems.push({
        id: 'locked',
        title: 'Check-ins are locked',
        detail: `Too many wrong codes. The server accepts check-ins again after ${new Date(status.lockedUntil).toLocaleTimeString()}.`,
        severity: 'warning',
        action: 'none',
      });
    }
  }

  return problems;
}

/**
 * Problems worth a local notification (spec: Bluetooth off or permissions missing). Not "Location is off": the
 * Android native code already notifies when the switch goes off (also while the app is closed) and clears it when on.
 */
export function notifiableProblems(problems: Problem[]): Problem[] {
  return problems.filter(
    (p) => p.severity === 'blocking' && p.action !== 'start' && p.id !== 'notifications-off' && p.id !== 'location-off',
  );
}
