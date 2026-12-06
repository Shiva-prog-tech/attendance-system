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
  student: { studentId: string; name: string; program: string } | null;
  gate: { roomId: number; name: string } | null;
}
export interface ChangeEvent {
  type: 'change';
  what: 'attendance' | 'students' | 'gates' | 'settings';
}
export type LiveEvent = CheckinEvent | ChangeEvent;

const bus = new EventEmitter();
bus.setMaxListeners(200);

export const publish = (event: LiveEvent): void => {
  bus.emit('event', event);
};

export function subscribe(listener: (event: LiveEvent) => void): () => void {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}
