import { EventEmitter } from 'node:events';

// In-process event bus feeding the dashboard's live stream (Server-Sent Events).
export interface CheckinEvent {
  type: 'checkin';
  id: string;
  at: string;
  accepted: boolean;
  reason: string;
  simulated: boolean;
  firstToday: boolean;
  status: string | null;
  /** Sent late by the phone (no network when it heard the beacon), in seconds; null when sent at once. */
  delayedSeconds?: number | null;
  student: { studentId: string; name: string; program: string } | null;
  gate: { roomId: number; name: string } | null;
}
/** A phone reported leaving the room. Only outcome 'left' ended a stay; the others are listed in the log only. */
export interface ExitEvent {
  type: 'exit';
  id: string;
  at: string;
  outcome: 'left' | 'already_left' | 'back_in_room' | 'not_checked_in';
  leftAt: string | null;
  status: string | null;
  student: { studentId: string; name: string; program: string };
  gate: { roomId: number; name: string } | null;
}
export interface ChangeEvent {
  type: 'change';
  what: 'attendance' | 'students' | 'gates' | 'settings';
}
export type LiveEvent = CheckinEvent | ExitEvent | ChangeEvent;

const bus = new EventEmitter();
bus.setMaxListeners(200);

// The last events, numbered, for dashboards that cannot keep a stream open (some proxies and tunnels hold
// streamed responses back): they fetch GET /events/since?after=<seq> every few seconds instead.
const KEEP = 200;
const recent: Array<{ seq: number; event: LiveEvent }> = [];
let seq = 0;

export const publish = (event: LiveEvent): void => {
  seq += 1;
  recent.push({ seq, event });
  if (recent.length > KEEP) recent.shift();
  bus.emit('event', event);
};

const boot = Date.now().toString(36);

/** Events after `after` (oldest first) and the number to ask from next time. Start with after = -1. The client sends
 * back `boot`: after a server restart, or when it is further behind than the kept events, it gets `missed: true` and
 * should reload what it shows. */
export function eventsSince(after: number, clientBoot: string): { boot: string; seq: number; events: LiveEvent[]; missed: boolean } {
  if (after < 0) return { boot, seq, events: [], missed: false };
  const oldest = recent[0]?.seq ?? seq + 1;
  const missed = clientBoot !== boot || after > seq || after < oldest - 1;
  return { boot, seq, events: missed ? [] : recent.filter((r) => r.seq > after).map((r) => r.event), missed };
}

export function subscribe(listener: (event: LiveEvent) => void): () => void {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}
