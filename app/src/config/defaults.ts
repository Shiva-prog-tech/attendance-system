import Constants from 'expo-constants';

type Extra = { defaultBeaconUuid?: string; defaultApiBaseUrl?: string };

const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

/** Values from app.json → expo.extra, overridable in Settings. */
export const DEFAULTS = {
  /** Campus-wide iBeacon UUID. Must match `set uuid` on every beacon (docs/03-beacon-firmware.md). */
  beaconUuid: extra.defaultBeaconUuid ?? '',
  /** e.g. https://<crm-api-host>/api/v1/beacon */
  apiBaseUrl: extra.defaultApiBaseUrl ?? '',
  cooldownSeconds: 600,
  minRssi: -100,
} as const;
