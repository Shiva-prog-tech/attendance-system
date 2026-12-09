# 07 · POC server and staff dashboard

**Status:** working proof of concept, 2026-12-06. Standalone: its own MongoDB database, not connected to the CRM.

The idea is the same as at a university gate: a student walks in, the phone hears the gate beacon, and the
student is marked present without doing anything. Staff watch a live page that shows who is in and who is missing.

```
ESP32 at the gate ──BLE──▶ student's phone app ──HTTP──▶ server/ (Express + MongoDB) ──live──▶ dashboard/ (staff)
room ID + code that        hears the beacon in the        checks the code against the         who is present, late,
changes every 30 s         background, posts a check-in   gate's key, marks the day            absent, as it happens
```

`server/` implements the same phone API as the planned CRM module (05 §3), so the app works unchanged. When the
POC is accepted, the CRM module from 05 replaces `server/` and the app only needs a new Server URL.

## 1. Run it

You need Node 24 and MongoDB 8 (`mongod` on the PATH). Everything runs on one laptop.

```bash
cd server
npm install
npm run mongo        # starts a private MongoDB in server/.data/db on 127.0.0.1:27017 (says so if it is already running)
                     # stop it with: npm run mongo -- --stop
npm run reset        # empty database for a real test: no students, one gate ("Main Gate", room 1) to set up
                     #   or: npm run seed  = demo data (48 students, 3 gates, 3 weeks of history)
npm run dev          # API + dashboard on http://localhost:4000

cd ../dashboard      # only when you change the dashboard
npm install
npm run build        # writes dashboard/dist, which the server serves on port 4000
npm run dev          # or: live-reload dashboard on http://localhost:5173 (forwards /api to :4000)
```

Open **http://localhost:4000** and sign in with `admin@ims.local` / `admin123` (change them in `server/.env`,
see `server/.env.example`). `npm run reset` and `npm run seed` wipe only the POC's own collections in
`ims_attendance_poc`. `seed` writes the demo students' phone logins to `server/.data/seed-credentials.csv`.

For real tests create `server/.env` with `DEMO_MODE=false` (it is not in git): no *Simulate arrivals*, no demo
sign-in hint. Without it, or with `true`, demo mode is on (use `npm run seed` for demo data). Restart `npm run dev` after
changing it. On a server (`NODE_ENV=production`) demo mode is off unless set, see [08](08-deploy.md).

On an empty database the **Today** page shows a *Get ready for a real test* guide with the four steps below and
ticks them off by itself; it disappears after the first real check-in.

## 2. Demo without any hardware (`DEMO_MODE=true`, `npm run seed`)

| Do this | What you see |
|---|---|
| **Today** page | How many students are in, the split into present / late / absent / not arrived yet, and the names of who is missing. *Arriving now* shows each student once (their first check-in); the **Check-in log** below lists every check-in, repeats and refused ones included, and every leaving, live. A pop-up for repeat check-ins can be switched off there |
| **Simulate arrivals → 10 students walk in** | Every 2.5 s a student "walks through" a gate. A toast pops up, the name appears at the top of *Arriving now*, and the gate card pulses. The simulator computes the real code from the gate's key, and the server checks it exactly as it checks a phone's |
| **Simulate arrivals → Try a fake (wrong) code** | The check-in is refused and shows as a warning. Five wrong codes lock that student out for 30 minutes |
| **⋯ on any student** | Mark present, absent or excused by hand. A staff mark always wins over the beacon |
| **Students** | A register for any day, with search, status filters, CSV export and *Add student*, which shows the new student's access code once |
| **A student's page** | Attendance rate, a calendar of every day, the full check-in log including refused ones, and *New access code* |
| **Reports** | Last 7 or 30 days, this month, or a custom range. Rate per day, students below 75% first, and CSV export |
| **Settings** | "On time until" and "Absent if not in by" times, and class days. Changing them recalculates everyone at once |

## 3. Real end to end: ESP32 + phone

Start from an empty database (`npm run reset`), with `npm run mongo` and `npm run dev` running in `server/`.

1. **Add students.** *Students → Add student* (or the button in the Today guide). Each student's 6-digit access
   code is shown once: note it down.
2. **Sync the gate beacon.** Flash firmware 0.2.0 or later once (docs/03 §8), then power the ESP32 where it will be
   mounted (any USB charger; no cable to the laptop). In Chrome or Edge on a laptop with Bluetooth or an Android phone,
   open **Gates**, press **Sync** on *Main Gate* → **Choose beacon** → pick `IMS-xxxx` from the list. After about
   5 seconds the dashboard says "IMS-xxxx is set up for Main Gate" and the beacon's LED stays on. The room key goes
   from the server to the beacon sealed; nobody sees it (docs/03 §6).
3. **Let phones reach the laptop.** The server runs inside WSL, which phones cannot see, and Windows blocks
   incoming connections on networks it treats as *Public*. **Settings → Phone access** shows the address students
   type (the laptop's Wi-Fi address, e.g. `192.168.1.40`) and ticks off three checks: laptop on Wi-Fi, port 4000
   forwarded to WSL, firewall rule. To fix the last two, open PowerShell **as administrator** in Downloads and run
   `powershell -ExecutionPolicy Bypass -File expose-server.ps1`. Answer **Y** when it asks to set the Wi-Fi to
   Private (home or office Wi-Fi only; `-AllowPublic` is the alternative). Press *Check again*: all three turn green.
   Then test from the phone: open `http://192.168.1.40:4000` in its browser; the dashboard sign-in page must appear.
   Run the script again after a laptop restart (WSL gets a new address; the check says so).
4. **Install and sign in.** Install `ims-attendance.apk` (Downloads). Type the **Server address** exactly as
   Settings shows it: `192.168.1.40` is enough, the app adds `http://` and `:4000/api/v1/beacon` (the full URL or the
   dashboard URL also work). Then the student ID and access code. Allow Nearby devices, Location *all the time*
   (precise) and Notifications. The Android emulator on the laptop uses `10.0.2.2` instead.
5. **Walk past the beacon.** Within seconds the student appears on the Today page as present (late after the
   *On time until* time), and the phone shows a notification. Testing in the evening? Set *On time until* and
   *Absent if not in by* late in Settings first, or the student shows as late.

If sign-in fails, the app says why: `localhost` or `127.0.0.1` means the phone itself; "Cannot reach …" means the
phone cannot see the laptop (same Wi-Fi? not mobile data? does the address open in the phone's browser?); "not
the attendance server" means a wrong address; "Student ID or access code is wrong" means just that.

## 4. How a status is decided

All times are Asia/Kolkata. "Today" runs from midnight to midnight there. The defaults are set on the Settings page.

| Status | Rule |
|---|---|
| Present | First accepted check-in at or before *On time until* (default 9:15 am). The 9:15 minute itself counts as on time |
| Late | First accepted check-in after *On time until* |
| Partial | Came in, but cannot reach the minimum time in the room any more (default 75 % of *Class starts* 9:00 – *Class ends* 5:00 pm = 6 h). Counts as not attended |
| Not arrived yet | No check-in, today, before *Absent if not in by* (default 11:00 am) |
| Absent | No check-in by *Absent if not in by*, or on any past class day |
| Excused | Set by staff (leave). Left out of the rate |
| No class | Not a class day, or before the student joined. Left out of everything |

A staff mark (present, absent or excused) always overrides the beacon and can be removed again.
**Attendance rate** = (present + late) ÷ (all class-day records − excused). Partial days count as not attended.

**Time in the room (check-out).** A check-in is not enough for the whole day. While a phone is in the room it checks in
again every 5 minutes (`HEARTBEAT_SECONDS`, default 300). The server joins these into *stays*
(`server/src/lib/presence.ts`):

- A stay ends when the phone reports leaving (`POST /exits`: no beacon heard any more, or the room heard too weakly
  for a minute), or when no check-in arrives for 2 × 5 min + 1 min = 11 minutes. Then the student left at the last
  check-in. A phone switched off, a stopped app and walking out all look the same: staff can correct the day by hand.
- An exit carries no beacon code, so it never adds time in the room: the stay ends at the last time the phone heard the
  room, but at most one check-in interval (5 min) after the last check-in. An iPhone's exit only shortens its stay.
- The check-in log lists every exit report with what it did: *Left* (ended the stay), *Left (already noted)* (a repeat),
  *Left (checked in again since)* (arrived after a newer check-in), *Left (not checked in)*. A stay that ended because
  the check-ins stopped shows as *Gone: check-ins stopped*, at the moment the server stopped counting it (11 minutes
  after the last check-in): that is the leaving no phone reported. A *left* pop-up shows for every stay an exit ends.
- A check-in within those 11 minutes after a stay ended continues it, so stepping out briefly or a phone missing the
  beacon for a moment does not split the day.
- An iPhone cannot repeat check-ins in the background (iOS gives the app about 25 s per wake-up). Its check-ins say
  `heartbeat_s: 0`, and its stay lasts until iOS reports leaving the region, else until class ends.
- Only time between *Class starts* and *Class ends* counts. As soon as the minimum can no longer be reached (time so
  far + all the class time left < minimum), the day shows as **partial**, also during the day.
- Days recorded before stays existed have none and are judged on the arrival only, as before.

The dashboard shows who is in the room now (Today, Gates), when each student left, and each stay on the student's page.
*Minimum time in class* 0 % turns the rule off.

Where a check-in from the phone could be faked, the server refuses it:

| Attempt | Server reply (`data.reason`) |
|---|---|
| Code older than about a minute (screenshot, forwarded code) | `invalid_code` |
| Marked `delayed` but heard more than 10 minutes ago | `too_late`, not counted as a wrong code (the code is not even checked) |
| Code from a different room or an unknown beacon | `invalid_code` / `unknown_room` |
| 5 wrong codes in 30 minutes | `locked` with HTTP 429 and `locked_until`, for 30 minutes |
| Signal weaker than the gate's *weakest signal accepted* (corridor, next room) | `weak_signal`, not counted as a wrong code |
| Gate switched off on the Gates page | `room_inactive` |
| No or expired sign-in token, or a token from a phone that is no longer the student's | HTTP 401 |
| Signing in on a phone that is not the student's registered one | HTTP 403 `device_mismatch` (staff approve the new phone) |
| Signing in on a phone registered to another student | HTTP 403 `device_taken` |
| An app that sends no phone ID (0.1.3 and older) | HTTP 426 `update_app` |
| A check-in from an app older than `MIN_APP_VERSION` (0.1.5: single signal readings) | HTTP 426 `update_app`, not counted as a wrong code |

The phone's `user` field is ignored: the student is whoever the sign-in token belongs to.

**One phone per student.** The first phone a student signs in on is registered to them (only a hash of the phone's
app-specific ID is stored). Signing in again ends their other sessions. Another phone gets 403 and appears on Today and
the student's page as *wants to sign in on …*: staff approve it (a lost or new phone) or decline it. A phone already
registered to another student is refused the same way; approving moves it. *Remove phone* lets the next phone register.
The token itself is tied to the phone: once staff move the student to another phone, the old token gets 401.

**Range of a gate.** On the Gates page, *Range* sets the weakest signal accepted for that room (dBm; any by default)
and the beacon's transmit power (applied at the next Sync; lower power = smaller area). Phones receive the limit with
the sign-in, with every check-in reply and from `GET /policy`; the server checks it again, so changing the app does not
help.

A single Bluetooth reading jumps by 10 dB or more, so phones (0.1.5 and newer) judge a room on the **median of the last
10 seconds** (at least 3 readings) and send that median as `rssi`. One strong reading in the corridor no longer checks a
student in, and one weak reading inside no longer drops out. Older apps sent single readings and are refused
(`426 update_app`, `MIN_APP_VERSION`, default 0.1.5).

Pick the limit by measuring, not from past check-ins (before a limit is set they include readings from outside, so the
dialog suggests no value): the app's home screen shows *Signal (10 s median)* and *Counts for check-in*. Note the median
on the back bench and just outside the door, choose a value a little below the back-bench one, then check that it says
Yes inside and No outside. Changing the beacon power changes every reading: Sync first, then measure and set the limit.
The dialog warns when the limit is stronger than most of this week's check-ins.

**Wait before checking in.** A phone checks in only after hearing a room at the required signal for 30 seconds
without a break (`DWELL_SECONDS`, Android; iOS has no time to wait in the background). Walking past the door is not
enough. Once in the room, the repeats need no wait.

**Beacon health.** Today and Gates warn when an active gate has no check-ins after *On time until* on a class day
(unplugged?), or when several phones got wrong codes in the last hour and none was accepted (the beacon lost its
clock after a power cut: Sync it), or when it has no beacon yet.

**Late check-ins.** A phone that heard the beacon but had no network keeps the check-in and sends it again for up to
9 minutes, marked `delayed` with the time it was heard. The server checks the code against that time (±2 minutes),
at most `LATE_CHECKIN_MINUTES` (default 10, 0 = off) back, and records the arrival at that time, so a student who
walked in at 9:10 with no signal is still on time. The check-in log shows it as *sent N min late*. Trade-off: a code
passed on to someone else could now be used for up to 10 minutes instead of about one, if they mark it delayed.
Every such check-in is visible in the log with its delay, and a day whose arrival came in late is flagged
*arrival sent late (phone offline)* on Today and the student's page.

### Loopholes and what closes them

| Loophole | What closes it now | What still gets through (and what real systems add) |
|---|---|---|
| Check in, then leave | Repeated check-ins, exit reports, minimum time in class → *partial* | Leaving with the app killed looks like a dead phone: the day ends at the last check-in, staff can correct it |
| Walk past the door, sit in the corridor or next room | Weakest signal per room on a 10-second median (server-checked), 30 s wait before checking in, lower beacon power | Needs the limit set per room from measured medians; phones differ by up to 10 dB |
| A friend signs in with your ID and code | One registered phone per student, staff approve a new one | — |
| One phone for several students | A phone can be registered to one student only | — |
| One student carries friends' phones | *In the room now* count to compare with a headcount | Only a person can check: universities add a selfie or fingerprint at check-in, or random roll calls |
| Code passed on to someone outside | Codes change every 30 s; the minimum time means passing codes for hours; delayed arrivals are flagged | A modified app could still do it. Real systems add app attestation (Play Integrity / App Attest) |
| Live rebroadcast of the beacon | As above; future codes cannot be computed without the room key | Same |
| Unplugged beacon, lost clock | Beacon-health warnings on Today and Gates | A DS3231 clock module, a beacon that reports its own health |
| Phone dead, Bluetooth off, app stopped | The app warns the student; staff can mark the day by hand | Not a loophole but a false absence |
| One check-in covers every class | Minimum time across class hours | Per-period attendance needs a timetable (which batch is in which room when) |

## 5. API

Every reply is `{ success, message, data }`. Rejected check-ins are HTTP 200 with `data.accepted: false`, as in 05 §3.

**Phone** (`/api/v1/beacon`, bearer token):

| Method and path | Purpose |
|---|---|
| `POST /test-login` | `{ tester_id, access_code, device_id, device_model, platform }` → `{ token, tester: { id, name }, expires_at, policy }`. Token valid 30 days, for this phone only. 10 wrong codes per ID in 15 min → 429; another phone → 403 (`device_mismatch`, `device_taken`); no `device_id` → 426 |
| `POST /checkins` | `{ room, code, rssi, observed_at, trigger, platform, heartbeat_s, delayed?, … }` → `{ accepted, reason, room, attendance: { date, status, first_seen_at }, delayed_seconds, policy }` |
| `POST /exits` | `{ room, observed_at }`: the phone left (last heard the beacon at `observed_at`). Ends the current stay → `{ closed, outcome, left_at }`; `outcome`: `left`, `already_left`, `back_in_room` or `not_checked_in`. Every exit is stored and listed in the check-in log |
| `GET /policy` | `{ heartbeat_seconds, dwell_seconds, stay_gap_seconds, rooms: [{ room, min_rssi }] }`: the rules the phone follows |
| `GET /checkins/me` | The student's last check-ins |

**Dashboard** (`/api/v1/admin`, httpOnly session cookie from `POST /login`, 12 hours):

| Method and path | Purpose |
|---|---|
| `GET /day?date=YYYY-MM-DD` | Everyone's status for one day with time in the room (`presence`: minutes, required, in the room now, left at, stays) and flags, totals, arrival bins, gates with health and how many are in the room, phones waiting for approval |
| `GET /checkins?date=YYYY-MM-DD&limit=50` | Every check-in of the day, newest first, refused ones included: student, gate, result, whether it was the arrival (`firstOfDay`), delay, signal, phone. With the leaving: `kind` is `checkin`, `exit` (an exit report; `reason` is its outcome) or `gone` (check-ins stopped, `reason: no_checkins`), with `leftAt`. Counts (`total`, `refused` are check-ins; `exits`); `limit` up to 500 |
| `GET /events` | Server-Sent Events: every check-in (accepted or refused), every exit report and every change, as it happens |
| `POST /students`, `GET/PATCH /students/:id`, `POST /students/:id/reset-code` | Students. The access code is returned once. The profile shows the registered phone and a phone waiting for approval |
| `POST /students/:id/phone/approve`, `POST /students/:id/phone/decline`, `DELETE /students/:id/phone` | Approve the phone that asked (moves it from another student if needed), decline it, or forget the registered phone. Each signs the student out |
| `PUT /attendance/:id/:date` | Staff mark `{ status: present / absent / excused / null, note }` |
| `GET/POST /gates`, `PATCH /gates/:roomId` | Gates. Keys never leave the server; lists show the key fingerprint, the gate's beacon (name, firmware, last Sync, clock offset, clock module), health, how many are in the room, `minRssi`, `txPower` and this week's signals. `PATCH` takes `minRssi` (−110…−30 or null) and `txPower` (−12, −9, −6, −3, 0, 3, 6, 9 or null) |
| `POST /beacons/prepare` | Bluetooth Sync step 1: `{ roomId, info: <beacon INFO hex>, confirm? }` → `{ syncId, package: <sealed hex>, beacon }`. 409 asks before moving or replacing a beacon (`reason`: `beacon_in_use`, `gate_has_beacon`), or refuses a beacon claimed by another server (`other_server`) |
| `POST /beacons/confirm` | Bluetooth Sync step 2: `{ syncId, result: <beacon RESULT hex> }` → the gate records its beacon. 422 when the beacon refused or its answer does not verify; 410 after 5 minutes |
| `GET /reports?from&to`, `GET /reports/export.csv?from&to` | Range report and CSV (Excel-safe: UTF-8 BOM, formula characters escaped) |
| `GET/PUT /settings` | Centre name, cut-off times, class hours (`startsAt`, `endsAt`), `minPresencePercent`, class days |
| `GET /phone-access`, `GET /setup` | The address phones use and what blocks them (Windows + WSL); progress of the Today guide |
| `POST /simulate/arrivals`, `POST /simulate/checkin` | Demo only (`DEMO_MODE=true`) |

`GET /api/health` and `GET /api/public/info` need no sign-in.

## 6. Data (MongoDB `ims_attendance_poc`)

| Collection | Holds |
|---|---|
| `students` | Student ID, name, batch, hashed access code (scrypt), lock-out counters, last phone seen, registered phone (hashed ID, model, since), a phone waiting for approval |
| `gates` | Room ID (= iBeacon major), name, entry gate or classroom, secret key (never returned by any call), key fingerprint, its beacon (device ID, public key, firmware, last Sync, clock offset), weakest signal accepted, beacon power for the next Sync |
| `beacon_syncs` | A Sync between prepare and confirm (deleted after 5 minutes) |
| `server_secrets` | The key beacons trust after their first Sync. `npm run reset` and `npm run seed` keep it: if it is lost, every beacon needs a factory reset (BOOT 10 s) |
| `checkins` | Every check-in as received, accepted or not, with the reason; whether it was the student's arrival that day; for a late one, how late. Simulated ones are flagged |
| `exits` | Every exit report as received: student, room, when the phone last heard it, what it did (outcome), where the stay ends now, the phone of the student's last check-in |
| `attendance` | One per student per day: first and last seen, first gate, count, stays in the room (from, to, room, heartbeat, exit reported), whether the arrival came in late, and any staff mark. Unique on (student, date) |
| `sessions` | Hashed sign-in tokens for phones (with the registered phone) and staff. MongoDB deletes expired ones by itself |
| `settings` | The rules in §4 |

## 7. Limits of the POC (fix before a real pilot)

- **Plain HTTP on the local network.** The APK allows cleartext traffic so it can talk to a laptop. A pilot needs
  HTTPS on a real host, and the app's cleartext setting turned off.
- One staff login from `.env`; no roles. The student-login limiter is in memory, so it resets on restart.
- Room keys and the beacon signing key are stored as plain hex in MongoDB, readable by anyone with database access.
  The CRM design (05) encrypts them. Back up the database (or set `BEACON_SIGNING_KEY`): losing the signing key means
  a factory reset at every beacon.
- Turn `DEMO_MODE=false` so nobody can simulate arrivals.
- Presence is the phone's, not the person's: a student could hand their phone to a friend. One phone per student
  stops shared accounts, not a friend carrying the phone. Compare *in the room now* with a headcount, or add a selfie
  or fingerprint check (§4, loopholes).
- A modified app could send codes heard by someone else. Real deployments add app attestation (Play Integrity, App
  Attest) so the server only trusts the genuine app.
- Attendance is per day (with a minimum time in class), not per lecture. Per-period attendance needs a timetable.

## 8. Tests

```bash
cd server && npm test     # 36 tests: rotating-code vectors, status and time-in-room rules, Sync, phone-access parsers, and the HTTP API against a test database
```

The API tests use the `ims_attendance_test` database, never the POC data, and need `npm run mongo` running.
They cover login, one phone per student (approval, moving a phone, old tokens refused), a valid check-in, repeats,
wrong codes up to lock-out, too weak a signal, leaving the room, unknown beacons, staff marks overriding the beacon,
CSV export, and keys never appearing in gate lists. `test/logic.test.ts` covers walking out, stepping out briefly,
exits, late exits, iPhone stays and the partial status. The dashboard was checked page by page in
headless Chromium at desktop and phone sizes, with no page errors.
