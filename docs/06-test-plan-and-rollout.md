# 06 · Test plan, rollout and scope

Status: draft for review · 2026-12-05

## 1. Devices

Record results **per phone model and OS version**. Minimum: one iPhone, one Pixel, one Samsung.
Add a Xiaomi or OnePlus if possible: those brands stop background apps aggressively. For every
Android phone, record whether battery optimisation was set to "Unrestricted".

## 2. What "working" means

| # | Test | Pass criterion | Evidence |
|---|---|---|---|
| 1 | **Beacon output** | nRF Connect shows the iBeacon with the right UUID and major. The minor changes every 30 s, on the :00/:30 boundary. | screenshot pair 30 s apart |
| 2 | **Code check** | `test <t>` on the beacon equals `GET /beacon/rooms/:id/test-code?t=<t>` for 3 times. Every vector in `docs/test-vectors.json` passes in the firmware unit test and the server jest test. `key_fp` from `show` equals the room's `key_fingerprint`. | serial log, CI output |
| 3 | **App open** | Within 10 s of opening the app in the room: Status shows the beacon, and the server replies `accepted`. | app screenshot + CSV row |
| 4 | **App closed / phone locked** | Leave the room for **≥ 2 min** (iOS exit detection takes ≥ 30 s), come back with the phone locked and the app swiped away. Measure *entering the room → check-in row on the server*. Repeat 10× per phone. Report the median, the 90th percentile and misses. | log CSV + server CSV |
| 5 | **Coverage** | For each TX power level (−12 … +9 dBm), record detection at the back of the room, in the hallway, and in the next room. Choose the lowest level that covers the room and not the hallway. Record the chosen level and `minRssi`. | coverage table |
| 6 | **Bluetooth off / permission denied** | Status shows the problem, a notification appears, and **no** check-in row is recorded. | screenshot + server CSV |
| 7 | **Replay** | Note a minor from nRF Connect. About 2 min later, POST it with curl and a valid token. The server returns `accepted: false, reason: invalid_code`. | curl output |
| 8 | **Battery** | A normal workday with the app installed and running vs. without it, same phone. Report the percentage-point difference. | OS battery screen |
| 9 | **Beacon restart** | Unplug and replug the ESP32. The LED blinks fast and **nRF Connect shows nothing** until NTP sync, then advertising resumes with the correct minor. | video or screenshots |
| 10 | **Lockout** (added) | 5 wrong codes → 6th request returns 429 even with a valid code. The lock expires after 30 min. | curl output |

Reliability target to move to a student pilot (proposal): **≥ 95 % of entries detected within
2 minutes** on every tested model, with the app closed.

### Results template (one row per attempt)

| date | tester | phone model | OS | battery setting | test # | room | TX dBm | app state | entered at | server received_at | latency s | accepted | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|

The app's **Debug log → Share as CSV** gives the phone-side timestamps. `GET /beacon/checkins/export` gives the server side.

## 3. Rollout phases

| Phase | Scope | Exit criteria |
|---|---|---|
| **0 · Prep** | Decide the open questions in [01 §5](01-analysis.md#5-open-questions-need-an-owner). Order 3–5 ESP32-DevKitC boards. Generate the campus UUID. Get an Apple Developer account. | owners assigned |
| **1 · Internal prototype** (this spec) | 1–3 rooms at one centre, team phones only. Firmware, app (test login and mock mode), CRM beacon module storing check-ins only, CSV export. | test plan 1–10 pass; reliability report per device |
| **2 · Pilot** | Student login via IMS token. Classes get rooms. Beacon check-ins write `present` (manual marks win). Device binding + App Attest / Play Integrity. CRM screens for rooms and check-ins. | privacy review done; ≥ 95 % detection; mentor feedback |
| **3 · Production** | Flash encryption + secure boot on beacons. Firmware updates over Wi-Fi. Fallback check-in for students without a compatible phone. Monitoring (beacon heartbeat, per-room failure alerts). | security review |

## 4. Out of scope for Phase 1

* Rollout to students, consent, and privacy/legal review. In India this means the **Digital
  Personal Data Protection Act, 2023** (the spec's FERPA reference is a US law). All of it
  comes before any student pilot.
* A fallback check-in for students without a compatible phone.
* Production hardening: flash encryption, secure boot, firmware updates over Wi-Fi.
* Writing into CRM class attendance (Phase 2), the face check, and the gate/daily-attendance
  model from the explainer.
