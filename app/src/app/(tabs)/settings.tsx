import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { useState } from 'react';
import { Alert, Platform, ScrollView, Text } from 'react-native';

import { Button, Card, Field, Row, colors, styles } from '../../components/ui';
import { formatDateTime } from '../../lib/format';
import { validateSettings } from '../../lib/session';
import { useSession } from '../../state/session';

export default function SettingsScreen() {
  const { session, settings, saveSettings, signOut } = useSession();
  const [uuid, setUuid] = useState(settings.beaconUuid);
  const [cooldown, setCooldown] = useState(String(settings.cooldownSeconds));
  const [minRssi, setMinRssi] = useState(String(settings.minRssi));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    const result = validateSettings({ beaconUuid: uuid, cooldownSeconds: cooldown, minRssi });
    if (!result.ok) {
      setError(result.error);
      setSaved(false);
      return;
    }
    setError(null);
    await saveSettings(result.settings);
    // Settings only change here (the root layout renders after they load), so the form owns its state.
    setUuid(result.settings.beaconUuid);
    setCooldown(String(result.settings.cooldownSeconds));
    setMinRssi(String(result.settings.minRssi));
    setSaved(true);
  };

  const confirmSignOut = () =>
    Alert.alert('Sign out?', 'Detection stops and your session is removed from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <Card title="Account">
        <Row label="Student" value={session?.displayName ?? '—'} />
        <Row label="User ID" value={session?.userId ?? '—'} mono />
        <Row label="Mode" value={session?.mode === 'mock' ? 'Detection-only (mock)' : 'Test login'} />
        <Row label="Server" value={session?.mode === 'mock' ? 'none' : (session?.apiBaseUrl ?? '—')} />
        {session?.expiresAt ? <Row label="Session expires" value={formatDateTime(session.expiresAt)} mono /> : null}
        <Text style={styles.hint}>To change the server, sign out and sign in again.</Text>
        <Button label="Sign out" kind="danger" onPress={confirmSignOut} />
      </Card>

      <Card title="Beacon">
        <Field
          label="Campus beacon UUID"
          value={uuid}
          onChangeText={(t) => {
            setUuid(t);
            setSaved(false);
          }}
          autoCapitalize="characters"
          hint="Must match `set uuid` on the beacons."
        />
        {session?.policy ? (
          <>
            <Row label="Check-in repeats every" value={`${Math.round(session.policy.heartbeatSeconds / 60)} min (set by your centre)`} />
            <Row label="Wait before checking in" value={`${session.policy.dwellSeconds} s in range (set by your centre)`} />
            {Object.entries(session.policy.roomMinRssi).map(([room, min]) => (
              <Row key={room} label={`Room ${room} needs`} value={`${min} dBm or stronger (10 s median)`} />
            ))}
          </>
        ) : (
          <Field
            label="Cooldown after an accepted check-in (seconds)"
            value={cooldown}
            onChangeText={(t) => {
              setCooldown(t);
              setSaved(false);
            }}
            keyboardType="number-pad"
            hint="No new check-in for the same room within this time. Default 600."
          />
        )}
        <Field
          label="Minimum RSSI (dBm)"
          value={minRssi}
          onChangeText={(t) => {
            setMinRssi(t);
            setSaved(false);
          }}
          keyboardType="numbers-and-punctuation"
          hint={session?.policy ? 'Your own extra limit, on top of the room limits above. -100 adds none.' : 'Ignore weaker signals, e.g. -80 to drop the hallway. -100 turns the filter off. Tune per room (test plan #5).'}
        />
        {error ? <Text style={{ color: colors.bad }}>{error}</Text> : null}
        {saved ? <Text style={{ color: colors.ok }}>Saved. Detection uses the new values now.</Text> : null}
        <Button label="Save" onPress={save} />
      </Card>

      <Card title="This phone (for test results)">
        <Row label="Model" value={`${Device.manufacturer ?? ''} ${Device.modelName ?? ''}`.trim() || '—'} />
        <Row label="OS" value={`${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${Device.osVersion ?? ''}`} />
        <Row label="App version" value={`${Application.nativeApplicationVersion ?? '—'} (${Application.nativeBuildVersion ?? '—'})`} />
      </Card>
    </ScrollView>
  );
}
