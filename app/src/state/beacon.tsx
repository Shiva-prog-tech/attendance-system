// Bridges the native ImsBeacon module into React: config sync, live status/events, log, problems.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';

import { findProblems, notifiableProblems, type PermissionSnapshot, type Problem } from '../lib/problems';
import { buildNativeConfig, signedOutNativeConfig } from '../lib/session';
import { ImsBeacon, type BeaconStatus, type LogEntry } from '../native/beacon';
import { notifyProblems } from '../services/alerts';
import { fetchPolicy } from '../services/api';
import { canStartDetection, getPermissionSnapshot } from '../services/permissions';
import { useSession } from './session';

const LOG_LIMIT = 500;

type BeaconContextValue = {
  /** False in Expo Go / when the native module is not compiled in. */
  available: boolean;
  status: BeaconStatus | null;
  permissions: PermissionSnapshot | null;
  problems: Problem[];
  log: LogEntry[];
  lastError: string | null;
  refresh(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  checkInNow(): Promise<void>;
  clearLog(): Promise<void>;
  /** Re-read the full persisted log (e.g. for CSV export). */
  loadFullLog(): Promise<LogEntry[]>;
};

const BeaconContext = createContext<BeaconContextValue | null>(null);

export function BeaconProvider({ children }: { children: ReactNode }) {
  const { ready, session, settings, updatePolicy } = useSession();
  const [status, setStatus] = useState<BeaconStatus | null>(null);
  const [permissions, setPermissions] = useState<PermissionSnapshot | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!ImsBeacon) return;
    try {
      const [s, entries] = await Promise.all([ImsBeacon.getStatus(), ImsBeacon.getLog(LOG_LIMIT)]);
      setStatus(s);
      setLog(entries);
      setPermissions(await getPermissionSnapshot(s));
    } catch (e) {
      setLastError((e as Error).message);
    }
  }, []);

  // Live native events.
  useEffect(() => {
    if (!ImsBeacon) return;
    const subs = [
      ImsBeacon.addListener('onStatus', (s) => setStatus(s)),
      ImsBeacon.addListener('onLog', (entry) => setLog((prev) => [entry, ...prev].slice(0, LOG_LIMIT))),
      ImsBeacon.addListener('onBeacon', (reading) =>
        setStatus((prev) => (prev ? { ...prev, lastBeacon: reading } : prev)),
      ),
      ImsBeacon.addListener('onCheckin', (result) =>
        setStatus((prev) => (prev ? { ...prev, lastCheckin: result } : prev)),
      ),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);

  // Push session + settings to native whenever they change; resume detection if it was enabled.
  // Waits for `ready`: before the stored session is restored, `session` is null, and treating that
  // as a sign-out would stop detection on every launch.
  useEffect(() => {
    if (!ImsBeacon || !ready) return;
    let cancelled = false;
    (async () => {
      try {
        if (!session) {
          const s = await ImsBeacon.getStatus();
          if (s.enabled) await ImsBeacon.stop();
          if (s.configured) await ImsBeacon.configure(signedOutNativeConfig(settings)); // wipes the token
        } else {
          await ImsBeacon.configure(buildNativeConfig(session, settings));
          const s = await ImsBeacon.getStatus();
          const p = await getPermissionSnapshot(s);
          if (s.enabled && canStartDetection(p)) await ImsBeacon.start();
        }
        if (!cancelled) {
          setLastError(null);
          await refresh();
        }
      } catch (e) {
        if (!cancelled) setLastError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, session, settings, refresh]);

  // The server's detection rules (signal limit per room, check-in interval) can change on the dashboard: fetch them when
  // the app starts and comes back. Check-in replies also carry them, but a phone that filters on an old, stricter limit
  // would never send one.
  const sessionKey = session?.mode === 'test' ? `${session.apiBaseUrl}|${session.token}` : null;
  const syncPolicy = useCallback(async () => {
    if (!session || session.mode !== 'test') return;
    const policy = await fetchPolicy(session);
    if (policy) await updatePolicy(policy);
  }, [session, updatePolicy]);
  useEffect(() => {
    if (ready && sessionKey) void syncPolicy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionKey]);

  // Re-check when the app comes back (permissions may have changed in Settings).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refresh();
        void syncPolicy();
      }
    });
    return () => sub.remove();
  }, [refresh, syncPolicy]);

  const problems = useMemo(
    () => (session ? findProblems(status, permissions, Platform.OS === 'ios' ? 'ios' : 'android') : []),
    [session, status, permissions],
  );

  // Spec: notify when Bluetooth is off or permissions are missing (deduplicated in alerts.ts).
  const notifiable = notifiableProblems(problems);
  const notifiableKey = notifiable.map((p) => p.id).join(',');
  useEffect(() => {
    if (notifiable.length) void notifyProblems(notifiable).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifiableKey]);

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      if (!ImsBeacon) return;
      try {
        await fn();
        setLastError(null);
      } catch (e) {
        setLastError((e as Error).message);
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const value = useMemo<BeaconContextValue>(
    () => ({
      available: ImsBeacon != null,
      status,
      permissions,
      problems,
      log,
      lastError,
      refresh,
      start: () => run(() => ImsBeacon!.start()),
      stop: () => run(() => ImsBeacon!.stop()),
      checkInNow: () => run(() => ImsBeacon!.checkInNow()),
      clearLog: () => run(() => ImsBeacon!.clearLog()),
      loadFullLog: async () => (ImsBeacon ? ImsBeacon.getLog(2000) : []),
    }),
    [status, permissions, problems, log, lastError, refresh, run],
  );

  return <BeaconContext.Provider value={value}>{children}</BeaconContext.Provider>;
}

export function useBeacon(): BeaconContextValue {
  const ctx = useContext(BeaconContext);
  if (!ctx) throw new Error('useBeacon must be used inside <BeaconProvider>');
  return ctx;
}
