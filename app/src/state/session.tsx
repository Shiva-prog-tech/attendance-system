import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { DEFAULTS } from '../config/defaults';
import type { Session, Settings } from '../lib/session';

const SESSION_KEY = 'ims-attendance.session';
const SETTINGS_KEY = 'ims-attendance.settings';

const DEFAULT_SETTINGS: Settings = {
  beaconUuid: DEFAULTS.beaconUuid,
  cooldownSeconds: DEFAULTS.cooldownSeconds,
  minRssi: DEFAULTS.minRssi,
};

type SessionContextValue = {
  ready: boolean;
  session: Session | null;
  settings: Settings;
  signIn(session: Session): Promise<void>;
  signOut(): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [rawSession, rawSettings] = await Promise.all([
          SecureStore.getItemAsync(SESSION_KEY),
          AsyncStorage.getItem(SETTINGS_KEY),
        ]);
        if (cancelled) return;
        if (rawSession) setSession(JSON.parse(rawSession) as Session);
        if (rawSettings) setSettings({ ...DEFAULT_SETTINGS, ...(JSON.parse(rawSettings) as Partial<Settings>) });
      } catch (e) {
        console.warn('Could not restore session', e);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (next: Session) => {
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(next));
    setSession(next);
  }, []);

  const signOut = useCallback(async () => {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    setSession(null);
  }, []);

  const saveSettings = useCallback(async (next: Settings) => {
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    setSettings(next);
  }, []);

  const value = useMemo(
    () => ({ ready, session, settings, signIn, signOut, saveSettings }),
    [ready, session, settings, signIn, signOut, saveSettings],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}
