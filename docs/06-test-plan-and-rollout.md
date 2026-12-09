# 06 · Test plan, rollout and scope

Status: draft for review · 2026-12-05

## 1. Devices

Record results **per phone model and OS version**. Minimum: one iPhone, one Pixel, one Samsung.
Add a Xiaomi or OnePlus if possible: those brands stop background apps aggressively. For every
Android phone, record whether battery optimisation was set to "Unrestricted".

## 2. What "working" means

| # | Test | Pass criterion | Evidence |
|---|---|---|---|
| 1 | **Beacon output** | nRF Connect shows the iBeacon with the right UUID and major, and the name `IMS-xxxx` in the scan response. The minor changes every 30 s, on the :00/:30 boundary. **An iPhone (app or Locate Beacon) still ranges it although the advertisement is connectable** (firmware 0.2.0). | screenshot pair 30 s apart; iPhone screenshot |
| 2 | **Code check** | `test <t>` on the beacon equals `GET /beacon/rooms/:id/test-code?t=<t>` for 3 times. Every vector in `docs/test-vectors.json` passes in the firmware unit test and the server jest test. `key_fp` from `show` equals the room's `key_fingerprint`. | serial log, CI output |
| 3 | **App open** | Within 10 s of opening the app in the room: Status shows the beacon, and the server replies `accepted`. | app screenshot + CSV row |
| 4 | **App closed / phone locked** | Leave the room for **≥ 2 min** (iOS exit detection takes ≥ 30 s), come back with the phone locked and the app swiped away. Measure *entering the room → check-in row on the server*. Repeat 10× per phone. Report the median, the 90th percentile and misses. | log CSV + server CSV |
| 5 | **Coverage** | For each TX power level (−12 … +9 dBm), record detection at the back of the room, in the hallway, and in the next room. Choose the lowest level that covers the room and not the hallway. Record the chosen level and `minRssi`. | coverage table |
| 6 | **Bluetooth off / permission denied** | Status shows the problem, a notification appears, and **no** check-in row is recorded. | screenshot + server CSV |
| 7 | **Replay** | Note a minor from nRF Connect. About 2 min later, POST it with curl and a valid token. The server returns `accepted: false, reason: invalid_code`. | curl output |
| 8 | **Battery** | A normal workday with the app installed and running vs. without it, same phone. Report the percentage-point difference. | OS battery screen |
| 9 | **Beacon restart** | Unplug and replug the ESP32. **With a DS3231 module:** advertising resumes within seconds with the correct minor, no Sync needed. **Without:** the LED blinks fast and nRF Connect shows only `IMS-xxxx` ("needs a sync"), no iBeacon, until Sync. | video or screenshots |
| 11 | **Sync** (added) | From Chrome or Edge on a Windows laptop and on an Android phone: Gates → Sync → pick `IMS-xxxx`. "Set up" in under 15 s, 5 times out of 5, from 3 m away. `key_fp` from `show` equals the Gates page. A second laptop cannot connect while one is connected. | screen recording, serial log |
| 12 | **Factory reset** (added) | Hold BOOT 10 s: LED flickers after 2 s, then the board restarts as "never synced". Sync again works. A beacon claimed by another server is refused with the factory-reset message. | video, dashboard screenshot |
| 13 | **Group walk-in** (added) | 4 students, each with their own phone, walk in together. Every phone's check-in appears in the Today page's *Check-in log* within 10 s: first ones as *Arrived*, students already marked as *Again*. | dashboard screenshot |
| 14 | **No signal at the gate** (added) | Phone on airplane mode with Bluetooth on: walk past the beacon, Status shows *Saved · waiting for network*. Switch airplane mode off within 9 min: the check-in arrives, marked *sent N min late*, with the arrival time of the walk-past. After 10 min instead: Debug log shows *Gave up*. | Debug log + dashboard |
| 10 | **Lockout** (added) | 5 wrong codes → 6th request returns 429 even with a valid code. The lock expires after 30 min. | curl output |
| 15 | **Leave after checking in** (added) | Check in, stay 15 min, walk out of range with the app closed. Within 2 min (Android) the Today page shows *left at* the time you walked out, and the student's page lists the stay. Come back within 10 min: the same stay continues. Stay away: by *Class ends* the day is *Partial*. | dashboard screenshots |
| 16 | **Walk past / corridor** (added) | App 0.1.5 or newer. Read *Signal (10 s median)* on the app's home screen at the back bench and just outside the door; set the room's *weakest signal accepted* on Gates → Range a little below the back-bench value. *Counts for check-in*: Yes inside, No outside. Walk past the door without stopping: no check-in. Stand in the corridor for 2 min: no check-in. Inside: checked in after about 30 s. | dashboard + Debug log |
| 17 | **Another phone** (added) | Sign in with a student's ID and code on a second phone: refused, and staff see the request. Approve it: the first phone's next check-in is refused (sign in again), the second phone works. Sign in as another student on a registered phone: refused. | app + dashboard screenshots |
| 18 | **Beacon unplugged** (added) | On a class day, unplug the beacon before *On time until*. After it, Today and Gates warn *No check-ins yet today*. | dashboard screenshot |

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
