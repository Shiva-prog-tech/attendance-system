// Live updates from the server. Normally a stream (Server-Sent Events): every check-in at a gate arrives here within
// a second. Some proxies and tunnels hold a stream back; then the dashboard asks for new events every few seconds.
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { useToast } from '../components/toast';
import { api, ApiError } from './api';
import { REASON_SENTENCE, delayText, repeatPopupsOn } from './checkins';
import { fmtTime } from './format';
import { STATUS } from './status';
import type { CheckinEvent, ExitEvent, LiveEvent } from './types';

/** The stream's first message must arrive within this time, or the dashboard switches to asking. */
const HELLO_TIMEOUT_MS = 5000;
const POLL_MS = 3000;
const POLL_HIDDEN_MS = 15000;

interface LiveState {
  connected: boolean;
  /** 'stream': updates within a second. 'polling': within a few seconds. */
  mode: 'stream' | 'polling';
  /** studentId -> when they last checked in during this session (for "just arrived" highlights) */
  recent: Record<string, number>;
  /** roomId -> when its beacon last produced a check-in (for the gate pulse) */
  gatePulse: Record<number, number>;
  last: CheckinEvent | null;
}

const LiveContext = createContext<LiveState>({ connected: false, mode: 'stream', recent: {}, gatePulse: {}, last: null });
export const useLive = () => useContext(LiveContext);

export function LiveProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [state, setState] = useState<LiveState>({ connected: false, mode: 'stream', recent: {}, gatePulse: {}, last: null });

  useEffect(() => {
    const setConnected = (connected: boolean) => setState((s) => (s.connected === connected ? s : { ...s, connected }));
    const reloadAll = () => {
      for (const key of ['day', 'checkins', 'gates', 'reports', 'student', 'settings', 'setup']) void queryClient.invalidateQueries({ queryKey: [key] });
    };

    const onCheckin = (event: CheckinEvent) => {
      const now = Date.now();
      setState((s) => ({
        ...s,
        last: event,
        recent: event.accepted && event.student ? { ...s.recent, [event.student.studentId]: now } : s.recent,
        gatePulse: event.gate ? { ...s.gatePulse, [event.gate.roomId]: now } : s.gatePulse,
      }));
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      void queryClient.invalidateQueries({ queryKey: ['checkins'] });
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['setup'] });
      if (event.student) void queryClient.invalidateQueries({ queryKey: ['student', event.student.studentId] });

      const who = event.student?.name ?? 'Someone';
      const where = event.gate?.name ?? 'a gate';
      const late = delayText(event.delayedSeconds);
      const lateNote = late ? ` · ${late}` : '';
      if (event.accepted && event.firstToday && event.status) {
        const meta = STATUS[event.status];
        toast({
          tone: 'success',
          icon: meta.icon,
          color: meta.color,
          title: `${who} walked in`,
          description: `${where} · ${fmtTime(event.at)} · marked ${meta.label.toLowerCase()}${lateNote}`,
        });
      } else if (event.accepted) {
        // Already marked today: stored and listed in the check-in log; a pop-up only if staff want one.
        if (repeatPopupsOn()) {
          const already = event.status ? ` · already marked ${STATUS[event.status].label.toLowerCase()}` : '';
          toast({ tone: 'info', title: `${who} checked in again`, description: `${where} · ${fmtTime(event.at)}${already}${lateNote}` });
        }
      } else {
        toast({ tone: 'warning', title: `Check-in refused for ${who}`, description: `${where}: ${REASON_SENTENCE[event.reason] ?? event.reason}` });
      }
    };
    const onExit = (event: ExitEvent) => {
      void queryClient.invalidateQueries({ queryKey: ['checkins'] });
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['student', event.student.studentId] });
      // Leaving matters like arriving: always a pop-up (not one of the "repeats"). Exits that changed nothing are
      // listed in the check-in log only.
      if (event.outcome === 'left' && event.leftAt) {
        const where = event.gate ? `${event.gate.name} · ` : '';
        toast({ tone: 'info', title: `${event.student.name} left`, description: `${where}${fmtTime(event.leftAt)}` });
      }
    };
    const handle = (event: LiveEvent) => {
      if (event.type === 'checkin') onCheckin(event);
      else if (event.type === 'exit') onExit(event);
      else if (event.type === 'change') reloadAll();
    };

    // 1. The stream.
    let source: EventSource | null = new EventSource('/api/v1/admin/events');
    let healthy = false; // got "hello" since the last error
    let watchdog = 0;
    let pollTimer = 0;
    let stopped = false;
    const armWatchdog = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => !healthy && startPolling(), HELLO_TIMEOUT_MS);
    };
    source.addEventListener('hello', () => {
      healthy = true;
      window.clearTimeout(watchdog);
      setConnected(true);
    });
    source.onerror = () => {
      // The browser reconnects by itself; if no "hello" follows, switch to asking.
      if (healthy) armWatchdog();
      healthy = false;
      setConnected(false);
    };
    source.addEventListener('checkin', (msg: MessageEvent<string>) => handle(JSON.parse(msg.data) as LiveEvent));
    source.addEventListener('change', (msg: MessageEvent<string>) => handle(JSON.parse(msg.data) as LiveEvent));
    source.addEventListener('exit', (msg: MessageEvent<string>) => handle(JSON.parse(msg.data) as LiveEvent));
    armWatchdog();

    // 2. Asking every few seconds, when the stream is held back on the way.
    function startPolling() {
      if (stopped || !source) return;
      source.close();
      source = null;
      setState((s) => ({ ...s, mode: 'polling' }));
      let after = -1;
      let boot = '';
      const tick = async () => {
        try {
          const r = await api.get<{ boot: string; seq: number; events: LiveEvent[]; missed: boolean }>(
            `/v1/admin/events/since?after=${after}&boot=${encodeURIComponent(boot)}`,
          );
          if (r.missed) reloadAll();
          else r.events.forEach(handle);
          after = r.seq;
          boot = r.boot;
          setConnected(true);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(['me'], null);
          setConnected(false);
        }
        if (!stopped) pollTimer = window.setTimeout(tick, document.hidden ? POLL_HIDDEN_MS : POLL_MS);
      };
      void tick();
    }

    return () => {
      stopped = true;
      window.clearTimeout(watchdog);
      window.clearTimeout(pollTimer);
      source?.close();
    };
  }, [queryClient, toast]);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}
