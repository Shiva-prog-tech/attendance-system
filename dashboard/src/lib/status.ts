import { CircleCheck, CircleX, Clock, Hourglass, Moon, ShieldCheck, TimerOff, type LucideIcon } from 'lucide-react';

import type { Status } from './types';

export interface StatusMeta {
  label: string;
  /** one-line meaning, used in tooltips and legends */
  hint: string;
  color: string;
  /** text colour for a label printed inside a fill of this colour */
  onColor: string;
  /** soft background for pills */
  tint: string;
  icon: LucideIcon;
}

// Fixed status colours; every use pairs the colour with the icon and the label.
export const STATUS: Record<Status, StatusMeta> = {
  present: { label: 'Present', hint: 'Came in on time', color: '#0aac23', onColor: '#ffffff', tint: 'rgb(10 172 35 / 0.10)', icon: CircleCheck },
  late: { label: 'Late', hint: 'Came in after the on-time cut-off', color: '#fbb315', onColor: '#0b0b0b', tint: 'rgb(251 179 21 / 0.16)', icon: Clock },
  partial: { label: 'Partial', hint: 'Came in, but was in class for less than the minimum time', color: '#8b5cf6', onColor: '#ffffff', tint: 'rgb(139 92 246 / 0.12)', icon: TimerOff },
  absent: { label: 'Absent', hint: 'Did not come in', color: '#dc3c3d', onColor: '#ffffff', tint: 'rgb(220 60 61 / 0.10)', icon: CircleX },
  excused: { label: 'Excused', hint: 'Leave approved by staff', color: '#257de0', onColor: '#ffffff', tint: 'rgb(37 125 224 / 0.10)', icon: ShieldCheck },
  pending: { label: 'Not arrived yet', hint: 'No check-in yet today', color: '#a8adb5', onColor: '#0b0b0b', tint: 'rgb(168 173 181 / 0.18)', icon: Hourglass },
  off: { label: 'No class', hint: 'Not a class day for this student', color: '#e7e7e7', onColor: '#666666', tint: 'rgb(231 231 231 / 0.6)', icon: Moon },
};

/** Order used by every split of the day: arrived first, then the gaps. */
export const DAY_ORDER: Status[] = ['present', 'late', 'partial', 'excused', 'absent', 'pending'];

/** "2 h 05 min" */
export function fmtMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
}

export const isIn = (s: Status) => s === 'present' || s === 'late';
