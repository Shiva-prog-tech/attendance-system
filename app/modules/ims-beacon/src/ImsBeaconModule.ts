import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  BeaconConfig,
  BeaconStatus,
  BluetoothState,
  ImsBeaconModuleEvents,
  LogEntry,
} from './ImsBeacon.types';

declare class ImsBeaconNativeModule extends NativeModule<ImsBeaconModuleEvents> {
  /** Persist the configuration natively. Safe to call repeatedly; restarts monitoring if the UUID changed. */
  configure(config: BeaconConfig): Promise<void>;
  /** Start monitoring (and, on Android, the foreground service). Needs location (+ Android BLUETOOTH_SCAN). */
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): Promise<BeaconStatus>;
  /** iOS: shows the Core Bluetooth prompt if needed and resolves with the state. Android: resolves with the state. */
  requestBluetoothPermission(): Promise<BluetoothState>;
  /** Android only: opens the system question that turns battery optimisation off for this app. */
  requestIgnoreBatteryOptimizations?(): Promise<void>;
  /** Range now and post a check-in for the strongest beacon, ignoring the cooldown. */
  checkInNow(): Promise<void>;
  /** Newest first. */
  getLog(limit?: number): Promise<LogEntry[]>;
  clearLog(): Promise<void>;
}

/**
 * `null` when the native module is not compiled in (Expo Go, web, unit tests).
 * The app shows an explanation instead of crashing.
 */
const ImsBeacon = requireOptionalNativeModule<ImsBeaconNativeModule>('ImsBeacon');

export default ImsBeacon;
export type { ImsBeaconNativeModule };
