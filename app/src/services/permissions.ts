// Permission checks and requests (docs/04-mobile-app.md §6).
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

import type { PermState, PermissionSnapshot } from '../lib/problems';
import { ImsBeacon, type BeaconStatus } from '../native/beacon';

type ExpoPermission = { status: string; canAskAgain: boolean };

const fromExpo = (p: ExpoPermission): PermState => {
  if (p.status === 'granted') return 'granted';
  if (p.status === 'undetermined') return 'undetermined';
  return p.canAskAgain ? 'denied' : 'blocked';
};

const androidApi = Platform.OS === 'android' ? Number(Platform.Version) : 0;
export const needsBluetoothScanPermission = Platform.OS === 'android' && androidApi >= 31;

// Android cannot report "never ask again" from check(); remember the last request result.
let scanBlocked = false;

async function bluetoothScanState(): Promise<PermState> {
  if (!needsBluetoothScanPermission) return 'notApplicable';
  const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN);
  if (granted) return 'granted';
  return scanBlocked ? 'blocked' : 'denied';
}

function bluetoothStatusState(status: BeaconStatus | null): PermState {
  if (Platform.OS !== 'ios') return 'notApplicable';
  switch (status?.bluetooth) {
    case 'notDetermined':
      return 'undetermined';
    case 'unauthorized':
      return 'blocked';
    case undefined:
      return 'undetermined';
    default:
      return 'granted';
  }
}

export async function getPermissionSnapshot(status: BeaconStatus | null): Promise<PermissionSnapshot> {
  const [fg, bg, notif, scan] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
    Notifications.getPermissionsAsync(),
    bluetoothScanState(),
  ]);
  const precise =
    Platform.OS === 'ios'
      ? fg.granted && fg.ios?.accuracy !== 'reduced'
      : fg.granted && fg.android?.accuracy === 'fine';
  return {
    locationForeground: fromExpo(fg),
    locationBackground: fromExpo(bg),
    preciseLocation: precise,
    bluetoothScan: scan,
    bluetoothStatus: bluetoothStatusState(status),
    notifications: fromExpo(notif),
    backgroundRunning: backgroundRunningState(status),
  };
}

function backgroundRunningState(status: BeaconStatus | null): PermState {
  if (Platform.OS !== 'android' || status?.batteryUnrestricted === undefined) return 'notApplicable';
  return status.batteryUnrestricted ? 'granted' : 'denied';
}

/** Android: the system question "let IMS Attendance run in the background?" (battery optimisation off). */
export async function requestBackgroundRunning(): Promise<void> {
  if (Platform.OS !== 'android' || !ImsBeacon?.requestIgnoreBatteryOptimizations) return;
  await ImsBeacon.requestIgnoreBatteryOptimizations();
}

export async function requestLocationForeground(): Promise<PermState> {
  return fromExpo(await Location.requestForegroundPermissionsAsync());
}

/**
 * iOS: asks for "Always" (must follow "While Using"; after "Allow Once" iOS silently refuses, so
 * the screen offers Settings instead). Android 11+: opens the system page with "Allow all the time".
 */
export async function requestLocationBackground(): Promise<PermState> {
  return fromExpo(await Location.requestBackgroundPermissionsAsync());
}

export async function requestNotifications(): Promise<PermState> {
  return fromExpo(await Notifications.requestPermissionsAsync());
}

export async function requestBluetoothScan(): Promise<PermState> {
  if (!needsBluetoothScanPermission) return 'notApplicable';
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, {
    title: 'Find the classroom beacon',
    message: 'IMS Attendance scans for the Bluetooth beacon in your classroom to record your attendance.',
    buttonPositive: 'Continue',
  });
  scanBlocked = result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;
  if (result === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
  return scanBlocked ? 'blocked' : 'denied';
}

/** iOS only: shows the Core Bluetooth prompt (used solely to display whether Bluetooth is on). */
export async function requestBluetoothStatus(): Promise<PermState> {
  if (Platform.OS !== 'ios' || !ImsBeacon) return 'notApplicable';
  const state = await ImsBeacon.requestBluetoothPermission();
  if (state === 'unauthorized') return 'blocked';
  if (state === 'notDetermined') return 'undetermined';
  return 'granted';
}

export function openAppSettings(): void {
  void Linking.openSettings();
}

/** Opens the system Bluetooth settings where possible, else the app's settings page. */
export function openBluetoothSettings(): void {
  if (Platform.OS === 'android') {
    Linking.sendIntent('android.settings.BLUETOOTH_SETTINGS').catch(() => Linking.openSettings());
  } else {
    void Linking.openSettings();
  }
}

/** Opens the system Location settings (the switch itself is in quick settings). */
export function openLocationSettings(): void {
  if (Platform.OS === 'android') {
    Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => Linking.openSettings());
  } else {
    void Linking.openSettings();
  }
}

/** Minimum needed before native `start()` succeeds. */
export function canStartDetection(p: PermissionSnapshot): boolean {
  return (
    p.locationForeground === 'granted' &&
    (p.bluetoothScan === 'granted' || p.bluetoothScan === 'notApplicable')
  );
}

/** Everything required for background detection (the permission screen's "done" state). */
export function allRequiredGranted(p: PermissionSnapshot): boolean {
  return (
    canStartDetection(p) &&
    p.locationBackground === 'granted' &&
    p.preciseLocation &&
    (Platform.OS === 'ios' || p.notifications === 'granted') &&
    p.backgroundRunning !== 'denied'
  );
}
