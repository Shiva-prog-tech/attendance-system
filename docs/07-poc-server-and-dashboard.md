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
| **Today** page | How many students are in, the split into present / late / absent / not arrived yet, and the names of who is missing |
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
2. **Set up the gate beacon.** Plug the ESP32 into the laptop by USB and close any browser tab connected to it. On
   **Gates**, choose **Set up beacon** on *Main Gate* → *Create key*. Copy the command it shows
   (`powershell -ExecutionPolicy Bypass -File provision-beacon.ps1 -Room 1 -Key <64 hex> -SetTime`) and run it in
   PowerShell from the folder that holds `provision-beacon.ps1` (Downloads). It asks for the Wi-Fi password itself.
   The key fingerprint it prints must match the one on the Gates page.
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
| Not arrived yet | No check-in, today, before *Absent if not in by* (default 11:00 am) |
| Absent | No check-in by *Absent if not in by*, or on any past class day |
| Excused | Set by staff (leave). Left out of the rate |
| No class | Not a class day, or before the student joined. Left out of everything |

A staff mark (present, absent or excused) always overrides the beacon and can be removed again.
**Attendance rate** = (present + late) ÷ (all class-day records − excused).

Where a check-in from the phone could be faked, the server refuses it:

| Attempt | Server reply (`data.reason`) |
|---|---|
| Code older than about a minute (screenshot, forwarded code) | `invalid_code` |
| Code from a different room or an unknown beacon | `invalid_code` / `unknown_room` |
| 5 wrong codes in 30 minutes | `locked` with HTTP 429 and `locked_until`, for 30 minutes |
| Gate switched off on the Gates page | `room_inactive` |
| No or expired sign-in token | HTTP 401 |

The phone's `user` field is ignored: the student is whoever the sign-in token belongs to.

## 5. API

Every reply is `{ success, message, data }`. Rejected check-ins are HTTP 200 with `data.accepted: false`, as in 05 §3.

**Phone** (`/api/v1/beacon`, bearer token):

| Method and path | Purpose |
|---|---|
| `POST /test-login` | `{ tester_id, access_code }` → `{ token, tester: { id, name }, expires_at }`. Token valid 30 days. 10 wrong codes per ID in 15 min → 429 |
| `POST /checkins` | `{ room, code, rssi, observed_at, trigger, platform, … }` → `{ accepted, reason, room, attendance: { date, status, first_seen_at } }` |
| `GET /checkins/me` | The student's last check-ins |

**Dashboard** (`/api/v1/admin`, httpOnly session cookie from `POST /login`, 12 hours):

| Method and path | Purpose |
|---|---|
| `GET /day?date=YYYY-MM-DD` | Everyone's status for one day, totals, arrival bins, gates |
| `GET /events` | Server-Sent Events: every check-in (accepted or refused) and every change, as it happens |
| `POST /students`, `GET/PATCH /students/:id`, `POST /students/:id/reset-code` | Students. The access code is returned once |
| `PUT /attendance/:id/:date` | Staff mark `{ status: present / absent / excused / null, note }` |
| `GET/POST /gates`, `PATCH /gates/:roomId`, `POST /gates/:roomId/new-key` | Gates. A key is returned once, with the provisioning command; lists only show its fingerprint |
| `GET /reports?from&to`, `GET /reports/export.csv?from&to` | Range report and CSV (Excel-safe: UTF-8 BOM, formula characters escaped) |
| `GET/PUT /settings` | Centre name, cut-off times, class days |
| `GET /phone-access`, `GET /setup` | The address phones use and what blocks them (Windows + WSL); progress of the Today guide |
| `POST /simulate/arrivals`, `POST /simulate/checkin` | Demo only (`DEMO_MODE=true`) |

`GET /api/health` and `GET /api/public/info` need no sign-in.

## 6. Data (MongoDB `ims_attendance_poc`)

| Collection | Holds |
|---|---|
| `students` | Student ID, name, batch, hashed access code (scrypt), lock-out counters, last phone seen |
| `gates` | Room ID (= iBeacon major), name, entry gate or classroom, secret key (never returned by list calls), key fingerprint |
| `checkins` | Every check-in as received, accepted or not, with the reason. Simulated ones are flagged |
| `attendances` | One per student per day: first and last seen, first gate, count, and any staff mark. Unique on (student, date) |
| `sessions` | Hashed sign-in tokens for phones and staff. MongoDB deletes expired ones by itself |
| `settings` | The rules in §4 |

## 7. Limits of the POC (fix before a real pilot)

- **Plain HTTP on the local network.** The APK allows cleartext traffic so it can talk to a laptop. A pilot needs
  HTTPS on a real host, and the app's cleartext setting turned off.
- One staff login from `.env`; no roles. The student-login limiter is in memory, so it resets on restart.
- Room keys are stored as plain hex in MongoDB, readable by anyone with database access. The CRM design (05)
  encrypts them.
- Turn `DEMO_MODE=false` so nobody can simulate arrivals.
- Presence is the phone's, not the person's: a student could hand their phone to a friend. Same as 02 §8.

## 8. Tests

```bash
cd server && npm test     # 15 tests: rotating-code vectors, status rules, phone-access parsers, and the HTTP API against a test database
```

The API tests use the `ims_attendance_test` database, never the POC data, and need `npm run mongo` running.
They cover login, a valid check-in, repeats, wrong codes up to lock-out, unknown beacons, staff marks overriding
the beacon, CSV export, and keys never appearing in gate lists. The dashboard was checked page by page in
headless Chromium at desktop and phone sizes, with no page errors.
