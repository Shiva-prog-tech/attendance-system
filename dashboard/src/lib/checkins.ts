// Words for check-in results, shared by the Today page's check-in log, a student's page and the live pop-ups.

/** Short label for the result column. */
export const REASON_LABEL: Record<string, string> = {
  ok: 'Accepted',
  invalid_code: 'Wrong code',
  too_late: 'Sent too late',
  weak_signal: 'Too far away',
  update_app: 'Old app',
  locked: 'Locked out',
  unknown_room: 'Unknown beacon',
  room_inactive: 'Gate switched off',
};

/** Result column for leaving: what the phone's exit report did (kind 'exit'), or the server's own conclusion (kind 'gone'). */
export const EXIT_LABEL: Record<string, string> = {
  left: 'Left',
  already_left: 'Left (already noted)',
  back_in_room: 'Left (checked in again since)',
  not_checked_in: 'Left (not checked in)',
  no_checkins: 'Gone: check-ins stopped',
};

/** Sentence for a "check-in refused" pop-up. */
export const REASON_SENTENCE: Record<string, string> = {
  invalid_code: 'the beacon code did not match',
  too_late: 'the phone had no connection for more than 10 minutes, so it came too late',
  weak_signal: 'the beacon signal was too weak (outside the room?)',
  update_app: 'the phone has an old app version and must update to check in',
  locked: 'too many wrong codes, locked for 30 min',
  unknown_room: 'that beacon is not registered',
  room_inactive: 'that gate is switched off',
};

/** "sent 6 min late" for a check-in the phone could not send at once (no network); null when it arrived at once. */
export function delayText(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds < 5) return null;
  return seconds < 60 ? `sent ${seconds} s late` : `sent ${Math.round(seconds / 60)} min late`;
}

// A pop-up for every repeat check-in helps while testing; with a full class it can be switched off (kept per browser).
const REPEAT_KEY = 'ims.repeatPopups';

export function repeatPopupsOn(): boolean {
  try {
    return localStorage.getItem(REPEAT_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setRepeatPopups(on: boolean): void {
  try {
    localStorage.setItem(REPEAT_KEY, on ? 'on' : 'off');
  } catch {
    // private mode: the choice lasts until the page is closed
  }
}
