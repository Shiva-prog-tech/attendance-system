import type { Rules } from '../lib/attendanceStatus.js';
import { parseHHMM } from '../lib/time.js';
import { Settings } from '../models/index.js';

export interface SettingsView {
  schoolName: string;
  onTimeUntil: string;
  absentAfter: string;
  startsAt: string;
  endsAt: string;
  minPresencePercent: number;
  workingDays: number[];
}

export async function getSettings(): Promise<SettingsView> {
  const doc = await Settings.findOneAndUpdate({ _id: 'rules' }, { $setOnInsert: { _id: 'rules' } }, { upsert: true, returnDocument: 'after' }).lean();
  return {
    schoolName: doc.schoolName ?? 'IMS Learning Centre',
    onTimeUntil: doc.onTimeUntil ?? '09:15',
    absentAfter: doc.absentAfter ?? '11:00',
    startsAt: doc.startsAt ?? '09:00',
    endsAt: doc.endsAt ?? '17:00',
    minPresencePercent: doc.minPresencePercent ?? 75,
    workingDays: doc.workingDays ?? [0, 1, 2, 3, 4, 5, 6],
  };
}

export const toRules = (s: SettingsView): Rules => ({
  onTimeUntil: parseHHMM(s.onTimeUntil),
  absentAfter: parseHHMM(s.absentAfter),
  startsAt: parseHHMM(s.startsAt),
  endsAt: parseHHMM(s.endsAt),
  minPresencePercent: s.minPresencePercent,
  workingDays: s.workingDays,
});

export async function getRules(): Promise<Rules> {
  return toRules(await getSettings());
}
