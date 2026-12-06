// Live updates from the server (Server-Sent Events). Every check-in at a gate arrives here within a second.
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { useToast } from '../components/toast';
import { fmtTime } from './format';
import { STATUS } from './status';
import type { CheckinEvent, LiveEvent } from './types';

interface LiveState {
  connected: boolean;
  /** studentId -> when they last checked in during this session (for "just arrived" highlights) */
  recent: Record<string, number>;
  /** roomId -> when its beacon last produced a check-in (for the gate pulse) */
  gatePulse: Record<number, number>;
  last: CheckinEvent | null;
}

const LiveContext = createContext<LiveState>({ connected: false, recent: {}, gatePulse: {}, last: null });
export const useLive = () => useContext(LiveContext);

const REASONS: Record<string, string> = {
  invalid_code: 'the beacon code did not match',
  locked: 'too many wrong codes, locked for 30 min',
  unknown_room: 'that beacon is not registered',
  room_inactive: 'that gate is switched off',
};

export function LiveProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [state, setState] = useState<LiveState>({ connected: false, recent: {}, gatePulse: {}, last: null });

  useEffect(() => {
    const source = new EventSource('/api/v1/admin/events');
    source.onopen = () => setState((s) => ({ ...s, connected: true }));
    source.onerror = () => setState((s) => ({ ...s, connected: false })); // the browser retries by itself

    const onCheckin = (msg: MessageEvent<string>) => {
      const event = JSON.parse(msg.data) as CheckinEvent;
      const now = Date.now();
      setState((s) => ({
        ...s,
        last: event,
        recent: event.accepted && event.student ? { ...s.recent, [event.student.studentId]: now } : s.recent,
        gatePulse: event.gate ? { ...s.gatePulse, [event.gate.roomId]: now } : s.gatePulse,
      }));
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['setup'] });
      if (event.student) void queryClient.invalidateQueries({ queryKey: ['student', event.student.studentId] });

      const who = event.student?.name ?? 'Someone';
      const where = event.gate?.name ?? 'a gate';
      if (event.accepted && event.firstToday && event.status) {
        const meta = STATUS[event.status];
        toast({
          tone: 'success',
          icon: meta.icon,
          color: meta.color,
          title: `${who} walked in`,
          description: `${where} · ${fmtTime(event.at)} · marked ${meta.label.toLowerCase()}`,
        });
      } else if (!event.accepted) {
        toast({ tone: 'warning', title: `Check-in refused for ${who}`, description: `${where}: ${REASONS[event.reason] ?? event.reason}` });
      }
    };
    const onChange = (msg: MessageEvent<string>) => {
      const event = JSON.parse(msg.data) as LiveEvent;
      if (event.type !== 'change') return;
      for (const key of ['day', 'gates', 'reports', 'student', 'settings', 'setup']) void queryClient.invalidateQueries({ queryKey: [key] });
    };
    source.addEventListener('checkin', onCheckin);
    source.addEventListener('change', onChange);
    return () => source.close();
  }, [queryClient, toast]);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}
