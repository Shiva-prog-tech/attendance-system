import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, RefreshControl, ScrollView, Text, View } from 'react-native';

import { Button, Card, Notice, Pill, Row, colors, styles, type Tone } from '../../components/ui';
import { formatAgo, formatClock, rangeLabel, reasonLabel, rssiLabel } from '../../lib/format';
import type { Problem } from '../../lib/problems';
import type { BeaconStatus } from '../../native/beacon';
import { openBluetoothSettings, openLocationSettings, requestBackgroundRunning } from '../../services/permissions';
import { useBeacon } from '../../state/beacon';
import { useSession } from '../../state/session';

/** Re-render every second so "x s ago" stays current. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function headline(status: BeaconStatus | null, blocking: number, now: Date): { title: string; detail: string; tone: Tone } {
  if (!status) return { title: 'Starting…', detail: 'Reading the detection state.', tone: 'neutral' };
  if (blocking > 0) {
    return { title: `Fix ${blocking} problem${blocking > 1 ? 's' : ''}`, detail: 'Attendance will not be recorded until they are fixed.', tone: 'bad' };
  }
  const c = status.lastCheckin;
  if (c?.queued && c.retryUntil && Date.parse(c.retryUntil) > now.getTime()) {
    return {
      title: 'Saved · waiting for network',
      detail: `No connection when you passed room ${c.room}. The phone sends it by itself until ${formatClock(c.retryUntil).slice(0, 5)}.`,
      tone: 'warn',
    };
  }
  if (c?.accepted && now.getTime() - Date.parse(c.at) < 2 * 60 * 60 * 1000) {
    return { title: `Checked in · room ${c.room}`, detail: `${formatClock(c.at)} (${formatAgo(c.at, now)})`, tone: 'ok' };
  }
  if (status.regionState === 'inside') return { title: 'Beacon nearby', detail: 'Checking you in…', tone: 'warn' };
  return { title: 'Ready', detail: 'You will be checked in when you enter a classroom.', tone: 'neutral' };
}

const yesNo = (ok: boolean, yes: string, no: string): { value: string; tone: Tone } => ({ value: ok ? yes : no, tone: ok ? 'ok' : 'bad' });

export default function StatusScreen() {
  const { available, status, permissions, problems, lastError, refresh, start, stop, checkInNow } = useBeacon();
  const { session } = useSession();
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const act = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  if (!available) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
        <Notice tone="bad" title="Native module missing">
          This build does not include the beacon module. Install a development build (npx expo run:android / run:ios, or the
          EAS development profile). Expo Go cannot detect beacons.
        </Notice>
      </ScrollView>
    );
  }

  const blocking = problems.filter((p) => p.severity === 'blocking');
  const head = headline(status, blocking.length, now);
  const ios = Platform.OS === 'ios';
  const beacon = status?.lastBeacon;
  const checkin = status?.lastCheckin;

  const problemAction = (p: Problem) => {
    switch (p.action) {
      case 'permissions':
        return <Button label="Fix permissions" kind="secondary" onPress={() => router.push('/permissions')} />;
      case 'bluetooth':
        return <Button label="Open Bluetooth settings" kind="secondary" onPress={openBluetoothSettings} />;
      case 'location':
        return <Button label="Open Location settings" kind="secondary" onPress={openLocationSettings} />;
      case 'battery':
        return <Button label="Allow" kind="secondary" busy={busy === 'battery'} onPress={() => act('battery', requestBackgroundRunning)} />;
      case 'start':
        return <Button label="Start detection" kind="secondary" busy={busy === 'start'} onPress={() => act('start', start)} />;
      case 'signin':
        return <Button label="Go to Settings to sign out" kind="secondary" onPress={() => router.push('/settings')} />;
      default:
        return null;
    }
  };

  const bt = status?.bluetooth;
  const location = status?.location ?? 'notDetermined';

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scroll}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await refresh();
            setRefreshing(false);
          }}
        />
      }
    >
      <Card tone={head.tone}>
        <Text style={{ fontSize: 22, fontWeight: '800', color: colors.ink }}>{head.title}</Text>
        <Text style={styles.p}>{head.detail}</Text>
      </Card>

      {problems.map((p) => (
        <Card key={p.id} tone={p.severity === 'blocking' ? 'bad' : 'warn'}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{p.title}</Text>
          <Text style={styles.p}>{p.detail}</Text>
          {problemAction(p)}
        </Card>
      ))}

      {lastError ? <Notice tone="bad" title="Last error">{lastError}</Notice> : null}

      <Card title="Last beacon">
        {beacon ? (
          <>
            <Row label="Room (major)" value={String(beacon.room)} mono />
            <Row label="Code (minor)" value={String(beacon.code)} mono />
            <Row label="Signal (10 s median)" value={`${beacon.rssi} dBm · ${rssiLabel(beacon.rssi)}`} mono />
            {rangeLabel(beacon) ? <Row label="Counts for check-in" value={rangeLabel(beacon)!} mono /> : null}
            <Row label="Seen" value={`${formatClock(beacon.seenAt)} · ${formatAgo(beacon.seenAt, now)}`} mono />
          </>
        ) : (
          <Text style={styles.p}>No beacon seen yet.</Text>
        )}
      </Card>

      <Card title="Last server reply">
        {checkin ? (
          <>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Result</Text>
              <Pill label={reasonLabel(checkin.reason)} tone={checkin.accepted ? 'ok' : 'bad'} />
            </View>
            <Row label="Room / code" value={`${checkin.room} / ${checkin.code}`} mono />
            <Row label="Trigger" value={checkin.trigger} />
            <Row label="Time" value={`${formatClock(checkin.at)} · ${formatAgo(checkin.at, now)}`} mono />
            <Row label="Latency" value={checkin.mock ? 'mock' : `${checkin.latencyMs} ms (HTTP ${checkin.httpStatus || '—'})`} mono />
            {checkin.delayed ? <Row label="Sent" value="Later (kept while offline)" /> : null}
            {status?.pendingCheckins ? <Row label="Waiting to send" value={String(status.pendingCheckins)} tone="warn" /> : null}
            {checkin.message ? <Text style={styles.hint}>{checkin.message}</Text> : null}
            {checkin.queued && checkin.retryUntil ? (
              <Text style={styles.hint}>Kept on the phone and sent again automatically until {formatClock(checkin.retryUntil).slice(0, 5)}.</Text>
            ) : null}
          </>
        ) : (
          <Text style={styles.p}>No check-in sent yet.</Text>
        )}
      </Card>

      <Card title="Phone">
        <Row
          label="Bluetooth"
          {...(bt === 'on'
            ? { value: 'On', tone: 'ok' as Tone }
            : bt === 'off'
              ? { value: 'Off', tone: 'bad' as Tone }
              : { value: bt === 'notDetermined' ? 'Unknown (not allowed to check)' : (bt ?? '—'), tone: 'warn' as Tone })}
        />
        <Row
          label="Location"
          {...yesNo(location === 'always', ios ? 'Always' : 'All the time', location === 'whenInUse' ? 'Only while using' : location)}
        />
        {status?.locationServices !== undefined ? (
          <Row label="Location switch" {...yesNo(status.locationServices, 'On', 'Off')} />
        ) : null}
        <Row label="Precise location" {...yesNo(status?.preciseLocation === true, 'On', 'Off')} />
        {!ios ? <Row label="Nearby devices" {...yesNo(status?.scanPermission !== 'denied', 'Allowed', 'Not allowed')} /> : null}
        <Row label="Notifications" {...yesNo(permissions?.notifications === 'granted', 'Allowed', 'Off')} />
        {status?.batteryUnrestricted !== undefined ? (
          <Row label="Runs when closed" {...yesNo(status.batteryUnrestricted, 'Yes', 'Battery saving may stop it')} />
        ) : null}
        <Row label="Detection" {...yesNo(status?.enabled === true && status.monitoring, 'Running', status?.enabled ? 'Starting / blocked' : 'Stopped')} />
        <Row label="Region" value={status?.regionState ?? '—'} tone={status?.regionState === 'inside' ? 'ok' : undefined} />
      </Card>

      <Button label="Check in now" busy={busy === 'checkin'} onPress={() => act('checkin', checkInNow)} />
      {status?.enabled ? (
        <Button label="Stop detection" kind="danger" busy={busy === 'stop'} onPress={() => act('stop', stop)} />
      ) : (
        <Button label="Start detection" kind="secondary" busy={busy === 'start'} onPress={() => act('start', start)} />
      )}
      <Button label="Permissions" kind="secondary" onPress={() => router.push('/permissions')} />

      <Text style={[styles.hint, { textAlign: 'center' }]}>
        {session?.displayName} · {session?.mode === 'mock' ? 'mock server (nothing is sent)' : session?.apiBaseUrl}
      </Text>
    </ScrollView>
  );
}
