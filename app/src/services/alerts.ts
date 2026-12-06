// Local notifications for problems (spec Part 2, item 6), at most once per problem every 6 hours.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import type { Problem } from '../lib/problems';

const CHANNEL_ID = 'attendance-problems';
const MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
const key = (id: string) => `alerts.lastShown.${id}`;

let channelReady: Promise<unknown> | null = null;

function ensureChannel(): Promise<unknown> {
  if (Platform.OS !== 'android') return Promise.resolve();
  channelReady ??= Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Attendance problems',
    // The enum exists at runtime (build/NotificationChannelManager.types.js); eslint-plugin-import misreads its compiled form.
    // eslint-disable-next-line import/namespace
    importance: Notifications.AndroidImportance.HIGH,
  });
  return channelReady;
}

export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

export async function notifyProblems(problems: Problem[], now: number = Date.now()): Promise<void> {
  if (problems.length === 0) return;
  const perm = await Notifications.getPermissionsAsync();
  if (!perm.granted) return;
  await ensureChannel();
  for (const problem of problems) {
    const last = Number(await AsyncStorage.getItem(key(problem.id)));
    if (Number.isFinite(last) && now - last < MIN_INTERVAL_MS) continue;
    await AsyncStorage.setItem(key(problem.id), String(now));
    await Notifications.scheduleNotificationAsync({
      content: { title: problem.title, body: `${problem.detail} Attendance will not be recorded until this is fixed.` },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
    });
  }
}
