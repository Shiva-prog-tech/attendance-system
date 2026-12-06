import type { Rules } from '../lib/attendanceStatus.js';
import { parseHHMM } from '../lib/time.js';
import { Settings } from '../models/index.js';

export interface SettingsView {
  schoolName: string;
  onTimeUntil: string;
  absentAfter: string;
  workingDays: number[];
}

export async function getSettings(): Promise<SettingsView> {
  const doc = await Settings.findOneAndUpdate({ _id: 'rules' }, { $setOnInsert: { _id: 'rules' } }, { upsert: true, returnDocument: 'after' }).lean();
  return {
    schoolName: doc.schoolName ?? 'IMS Learning Centre',
    onTimeUntil: doc.onTimeUntil ?? '09:15',
    absentAfter: doc.absentAfter ?? '11:00',
    workingDays: doc.workingDays ?? [0, 1, 2, 3, 4, 5, 6],
  };
}

export const toRules = (s: SettingsView): Rules => ({
  onTimeUntil: parseHHMM(s.onTimeUntil),
  absentAfter: parseHHMM(s.absentAfter),
  workingDays: s.workingDays,
});

export async function getRules(): Promise<Rules> {
  return toRules(await getSettings());
}
