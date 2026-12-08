import { config } from '../config.js';
import { stayGapMs } from '../lib/presence.js';
import { Gate } from '../models/index.js';

// Detection rules the phone follows, set here so a student cannot loosen them in the app. Sent at sign-in, with every
// check-in reply and from GET {base}/policy. The server checks the signal again itself (services/checkins.ts).

export interface RoomPolicy {
  room: number;
  /** Ignore readings weaker than this (dBm). null: any signal. */
  min_rssi: number | null;
}

export interface PhonePolicy {
  /** Check in again this often while in the room. */
  heartbeat_seconds: number;
  /** Hear the beacon this long before the first check-in of a visit. */
  dwell_seconds: number;
  /** No check-in for this long and the server counts the student as gone. */
  stay_gap_seconds: number;
  rooms: RoomPolicy[];
}

export const roomPolicy = (gate: { roomId: number; minRssi?: number | null }): RoomPolicy => ({
  room: gate.roomId,
  min_rssi: gate.minRssi ?? null,
});

export async function phonePolicy(): Promise<PhonePolicy> {
  const gates = await Gate.find({ active: true }, { roomId: 1, minRssi: 1 }).sort({ roomId: 1 }).lean();
  return {
    heartbeat_seconds: config.heartbeatSeconds,
    dwell_seconds: config.dwellSeconds,
    stay_gap_seconds: stayGapMs(config.heartbeatSeconds) / 1000,
    rooms: gates.map(roomPolicy),
  };
}

/** The policy for one reply: the common values and this room. */
export const replyPolicy = (gate: { roomId: number; minRssi?: number | null }) => ({
  heartbeat_seconds: config.heartbeatSeconds,
  dwell_seconds: config.dwellSeconds,
  stay_gap_seconds: stayGapMs(config.heartbeatSeconds) / 1000,
  rooms: [roomPolicy(gate)],
});
