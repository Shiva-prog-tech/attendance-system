import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button, Card, Field, Notice, colors, styles } from '../components/ui';
import { DEFAULTS } from '../config/defaults';
import { MOCK_API_BASE_URL } from '../native/beacon';
import { normalizeBaseUrl } from '../lib/session';
import { ApiError, testLogin } from '../services/api';
import { getDeviceIdentity } from '../services/device';
import { useBeacon } from '../state/beacon';
import { useSession } from '../state/session';

export default function SignInScreen() {
  const { signIn } = useSession();
  const { available } = useBeacon();
  const [mock, setMock] = useState(false);
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(DEFAULTS.apiBaseUrl);
  const [testerId, setTesterId] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const target = normalizeBaseUrl(apiBaseUrl);

  const submit = async () => {
    setError(null);
    const id = testerId.trim();
    if (!mock && (!id || !accessCode)) {
      setError('Enter your student ID and the access code.');
      return;
    }
    setBusy(true);
    try {
      if (mock) {
        const userId = id || 'mock-student';
        await signIn({ mode: 'mock', userId, displayName: userId, apiBaseUrl: MOCK_API_BASE_URL, token: null, expiresAt: null });
      } else {
        await signIn(await testLogin(apiBaseUrl, id, accessCode, await getDeviceIdentity()));
      }
      // The protected stack switches to the tabs; the tabs layout opens the permission flow if needed.
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Sign-in failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: 32 }]} keyboardShouldPersistTaps="handled">
          <View style={{ gap: 6 }}>
            <Text style={styles.h1}>IMS Attendance</Text>
            <Text style={styles.p}>Walk through the gate and you are marked present. Your phone notices the gate beacon and checks you in by itself.</Text>
          </View>

          {!available ? (
            <Notice tone="bad" title="Native module missing">
              This build does not include the beacon module. Expo Go cannot run it: install a development build
              (npx expo run:android / run:ios, or the EAS development profile).
            </Notice>
          ) : null}

          <Card>
            <View style={[styles.row, { minHeight: 44 }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>Detection-only (mock server)</Text>
                <Text style={styles.hint}>Measure detection without a server. Nothing is sent; replies are simulated.</Text>
              </View>
              <Switch value={mock} onValueChange={setMock} accessibilityLabel="Detection-only mock mode" />
            </View>
          </Card>

          <Card>
            {!mock ? (
              <Field
                label="Server address"
                value={apiBaseUrl}
                onChangeText={setApiBaseUrl}
                placeholder="e.g. 192.168.1.40"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                hint={
                  target
                    ? `Connects to ${target}. Staff see this address on the dashboard: Settings → Phone access.`
                    : 'The laptop address staff see on the dashboard: Settings → Phone access. The numbers alone are enough.'
                }
              />
            ) : null}
            <Field
              label={mock ? 'Student ID (optional)' : 'Student ID'}
              value={testerId}
              onChangeText={setTesterId}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="e.g. IMS2026001"
            />
            {!mock ? (
              <Field
                label="Access code"
                value={accessCode}
                onChangeText={setAccessCode}
                secureTextEntry
                keyboardType="number-pad"
                placeholder="6 digits from staff"
              />
            ) : null}
            {error ? <Text style={{ color: colors.bad, fontSize: 14 }}>{error}</Text> : null}
            <Button label={mock ? 'Start detection-only test' : 'Sign in'} onPress={submit} busy={busy} />
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
