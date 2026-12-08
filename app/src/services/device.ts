// This phone's identity for "one phone per student". The server stores only a hash of the ID.
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import type { DeviceIdentity } from './api';

const FALLBACK_KEY = 'ims-attendance.device-id';

/**
 * Android: the app's Android ID (same after reinstalling, different for every app and phone). iOS: identifierForVendor
 * (changes if the app is deleted and installed again: staff then approve the "new" phone). If neither is available, a
 * random ID kept in secure storage.
 */
async function deviceId(): Promise<string> {
  try {
    const id = Platform.OS === 'android' ? Application.getAndroidId() : await Application.getIosIdForVendorAsync();
    if (id) return id;
  } catch {
    // fall through
  }
  const kept = await SecureStore.getItemAsync(FALLBACK_KEY);
  if (kept) return kept;
  const made = `gen-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  await SecureStore.setItemAsync(FALLBACK_KEY, made);
  return made;
}

export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  return {
    id: await deviceId(),
    model: `${Device.manufacturer ?? ''} ${Device.modelName ?? ''}`.trim() || 'Unknown phone',
    platform: Platform.OS,
  };
}
