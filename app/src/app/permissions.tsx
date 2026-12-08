import { router } from 'expo-router';
import { useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';

import { Button, Card, Notice, Pill, styles, type Tone } from '../components/ui';
import type { PermState, PermissionSnapshot } from '../lib/problems';
import {
  allRequiredGranted,
  canStartDetection,
  needsBluetoothScanPermission,
  openAppSettings,
  requestBackgroundRunning,
  requestBluetoothScan,
  requestBluetoothStatus,
  requestLocationBackground,
  requestLocationForeground,
  requestNotifications,
} from '../services/permissions';
import { useBeacon } from '../state/beacon';

type Step = {
  id: string;
  title: string;
  why: string;
  state: PermState | 'off';
  required: boolean;
  /** Only shown once the previous step is granted (iOS "Always" needs "While Using" first). */
  visible: boolean;
  request?: () => Promise<unknown>;
  settingsHint?: string;
};

const iosAlways = 'Always';
const androidAlways = 'Allow all the time';

function stateLabel(state: Step['state']): { label: string; tone: Tone } {
  switch (state) {
    case 'granted':
      return { label: 'Allowed', tone: 'ok' };
    case 'blocked':
      return { label: 'Blocked: use Settings', tone: 'bad' };
    case 'denied':
      return { label: 'Not allowed', tone: 'bad' };
    case 'off':
      return { label: 'Off', tone: 'bad' };
    case 'notApplicable':
      return { label: 'Not needed', tone: 'neutral' };
    default:
      return { label: 'Not asked yet', tone: 'warn' };
  }
}

function buildSteps(p: PermissionSnapshot): Step[] {
  const ios = Platform.OS === 'ios';
  const fgGranted = p.locationForeground === 'granted';
  const steps: Step[] = [];
  if (!ios && needsBluetoothScanPermission) {
    steps.push({
      id: 'scan',
      title: 'Nearby devices',
      why: 'Lets the phone scan for the Bluetooth beacon in your classroom.',
      state: p.bluetoothScan,
      required: true,
      visible: true,
      request: requestBluetoothScan,
    });
  }
  steps.push({
    id: 'location',
    title: ios ? 'Location: While Using the App' : 'Location: precise',
    why: ios
      ? 'iOS only shows classroom beacons to apps that use Location Services. We never record where you are.'
      : 'Android treats beacon scanning as location. Choose "Precise": beacons are invisible with "Approximate".',
    state: p.locationForeground,
    required: true,
    visible: true,
    request: requestLocationForeground,
  });
  steps.push({
    id: 'background',
    title: ios ? `Location: ${iosAlways}` : `Location: ${androidAlways}`,
    why: ios
      ? 'Lets iOS wake the app when you walk into a classroom, even if the app is closed or the phone is locked.'
      : 'Keeps detection working while the app is closed. Android opens a settings page: choose "Allow all the time".',
    state: p.locationBackground,
    required: true,
    visible: fgGranted,
    request: requestLocationBackground,
    settingsHint: ios
      ? `If you chose "Allow Once", iOS will not ask again: open Settings → Location → ${iosAlways}.`
      : `Open Settings → Permissions → Location → ${androidAlways}.`,
  });
  if (fgGranted && !p.preciseLocation) {
    steps.push({
      id: 'precise',
      title: 'Precise location',
      why: 'Beacons cannot be detected with approximate location. Turn on "Precise Location" for this app in Settings.',
      state: 'off',
      required: true,
      visible: true,
    });
  }
  steps.push({
    id: 'notifications',
    title: 'Notifications',
    why: ios
      ? 'We warn you when Bluetooth is off or a permission is missing, so a check-in is not silently missed.'
      : 'Android needs this for the "detection running" notification, and we use it to warn you about problems.',
    state: p.notifications,
    required: !ios,
    visible: true,
    request: requestNotifications,
  });
  if (!ios && p.backgroundRunning !== 'notApplicable') {
    steps.push({
      id: 'battery',
      title: 'Run in the background',
      why: 'Phones stop apps in the background to save battery. Allow this so you are checked in when you walk in, even if you never open the app.',
      state: p.backgroundRunning,
      required: true,
      visible: true,
      request: requestBackgroundRunning,
      settingsHint: 'If no question appears: Settings → Apps → IMS Attendance → Battery → Unrestricted.',
    });
  }
  if (ios) {
    steps.push({
      id: 'bluetooth',
      title: 'Bluetooth status (optional)',
      why: 'Only used to show you whether Bluetooth is on. Detection works without it.',
      state: p.bluetoothStatus,
      required: false,
      visible: true,
      request: requestBluetoothStatus,
    });
  }
  return steps;
}

export default function PermissionsScreen() {
  const { permissions, refresh, start, status, lastError } = useBeacon();
  const [busy, setBusy] = useState<string | null>(null);

  if (!permissions) {
    return (
      <View style={[styles.screen, { padding: 16 }]}>
        <Text style={styles.p}>Checking permissions…</Text>
      </View>
    );
  }

  const steps = buildSteps(permissions).filter((s) => s.visible);
  const done = allRequiredGranted(permissions);

  const ask = async (step: Step) => {
    if (!step.request || step.state === 'blocked') {
      openAppSettings();
      return;
    }
    setBusy(step.id);
    try {
      await step.request();
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const finish = async () => {
    if (canStartDetection(permissions) && !status?.enabled) await start();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
      <Text style={styles.p}>
        Attendance is recorded automatically when your phone detects the classroom beacon. These permissions make that
        work even when the app is closed. Each one is explained below.
      </Text>

      {steps.map((step, index) => {
        const { label, tone } = stateLabel(step.state);
        const granted = step.state === 'granted' || step.state === 'notApplicable';
        return (
          <Card key={step.id} tone={granted ? undefined : step.required ? 'warn' : undefined}>
            <View style={styles.row}>
              <Text style={{ fontSize: 16, fontWeight: '700', flex: 1 }}>
                {index + 1}. {step.title}
              </Text>
              <Pill label={label} tone={tone} />
            </View>
            <Text style={styles.p}>{step.why}</Text>
            {!granted ? (
              <>
                <Button
                  label={step.request && step.state !== 'blocked' ? 'Allow' : 'Open Settings'}
                  onPress={() => ask(step)}
                  busy={busy === step.id}
                />
                {step.settingsHint && step.state !== 'undetermined' ? (
                  <>
                    <Text style={styles.hint}>{step.settingsHint}</Text>
                    <Button label="Open Settings" kind="secondary" onPress={openAppSettings} />
                  </>
                ) : null}
              </>
            ) : null}
          </Card>
        );
      })}

      {Platform.OS === 'android' ? (
        <Notice tone="neutral" title="Samsung, Xiaomi, OnePlus and similar phones">
          These brands stop background apps aggressively. In Settings → Apps → IMS Attendance → Battery, choose
          “Unrestricted”, and note the setting in your test results.
        </Notice>
      ) : null}

      {lastError ? <Notice tone="bad" title="Could not start detection">{lastError}</Notice> : null}

      <Button
        label={done ? 'Done: start detection' : canStartDetection(permissions) ? 'Continue with limited detection' : 'Close'}
        kind={done ? 'primary' : 'secondary'}
        onPress={finish}
      />
    </ScrollView>
  );
}
