# 04 · Mobile app (React Native, iOS + Android)

Status: Phase 1 implementation in [`app/`](../app) · updated 2026-12-06 to match the code · Implements the spec's Part 2. Decisions: D4–D7 in [01](01-analysis.md).

## 1. Stack

| Concern | Choice |
|---|---|
| Framework | **Expo SDK 58** (React Native 0.88, React 19.3), **development build**. Expo Go cannot load our native code. |
| Language | TypeScript, strict |
| Native code | Local Expo module **`ImsBeacon`** in `app/modules/ims-beacon`: Swift (Core Location, Core Bluetooth) and Kotlin (AltBeacon `2.21.2`) |
| Navigation | **Expo Router** (file-based routes in `src/app/`). `Stack.Protected` guards keep signed-out users on Sign in and signed-in users out of it. |
| Permissions | `expo-location` (when-in-use → always / background), `expo-notifications`, `PermissionsAndroid` (`BLUETOOTH_SCAN`), native Core Bluetooth prompt (iOS) |
| Storage | `expo-secure-store` (session), AsyncStorage (settings). The native module keeps its own copy of the config (iOS Keychain + UserDefaults, Android private SharedPreferences) so it can post check-ins while JS is not running. |
| Build / distribution | EAS Build: `development` (dev client, internal), `preview` (internal APK), `production` |
| Quality | Jest (`jest-expo`) unit tests for the pure logic in `src/lib` and `src/services/api.ts`, ESLint (`eslint-config-expo`), `tsc --noEmit` |

## 2. Why check-ins are posted natively

On iOS, region monitoring **relaunches a closed app** in the background and gives it a few
seconds. The React Native bridge and JS bundle may not be ready in time. On Android, AltBeacon
scans inside a **foreground service** that keeps running when the UI is gone. So the native
module does the whole job (detect → choose beacon → POST → log), and **mirrors** events to JS
when JS is running. JS configures it, shows state, and reads the persistent log.

## 3. Native module API (`modules/ims-beacon/src/ImsBeacon.types.ts`)

```ts
configure(config: BeaconConfig): Promise<void>   // persisted natively; safe to call repeatedly
start(): Promise<void>                           // begin monitoring (+ Android foreground service)
stop(): Promise<void>
getStatus(): Promise<BeaconStatus>
requestBluetoothPermission(): Promise<BluetoothState>  // iOS: Core Bluetooth prompt; Android: returns state
checkInNow(): Promise<void>                      // range now and post for the strongest beacon (manual trigger)
getLog(limit?: number): Promise<LogEntry[]>      // newest first, persisted across launches (cap 2,000)
clearLog(): Promise<void>

events: onLog(LogEntry) · onBeacon(BeaconReading) · onCheckin(CheckinResult) · onStatus(BeaconStatus)
```

`BeaconConfig`:

| Field | Meaning |
|---|---|
| `uuid` | campus UUID to monitor (one region, so it uses 1 of the 20 iOS region slots) |
| `apiBaseUrl` | e.g. `https://<crm-api>/api/v1/beacon`. The literal `mock` disables HTTP and records simulated replies (detection-only testing). |
| `headers` | sent with every check-in. Phase 1: `{ Authorization: "Bearer <token>" }`. Phase 2: `{ "x-api-key", "x-student-token" }`. |
| `userId` | sent as `user` (the spec's payload). The server ignores it for identity. |
| `cooldownSeconds` | no new post for a room within this time after an **accepted** check-in (default 600; the server's `heartbeatSeconds` replaces it when known). It belongs to the signed-in student: when a different student signs in on the phone, the wait, the lock and any unsent check-ins of the previous one are cleared |
| `minRssi` | ignore weaker readings (default −100 = off). The student's own extra limit: a room's limit from the server applies on top |
| `policy` | the server's rules (`DetectionPolicy`): `heartbeatSeconds` (check in again this often while in the room, 300), `dwellSeconds` (hear a room this long before the first check-in of a visit, 30, Android), `stayGapSeconds` (the server's "gone" time, 660), `roomMinRssi` (room → weakest accepted signal). From the sign-in and `GET /policy` (on every app start and return); every check-in reply carries the current values and the native code keeps the newest |
| `androidNotificationTitle`, `androidNotificationText` | text of the persistent foreground-service notification |

## 4. Check-in request (sent by native code)

`POST {apiBaseUrl}/checkins`, `Content-Type: application/json`, plus `headers`:

```json
{
  "user": "tester-07",
  "room": 4660,
  "code": 25759,
  "rssi": -63,
  "observed_at": "2026-12-05T03:30:04.512Z",
  "trigger": "enter",
  "platform": "ios",
  "os_version": "26.1",
  "device_model": "iPhone16,2",
  "app_version": "0.1.0",
  "heartbeat_s": 300
}
```

The first five fields are the spec's payload. The rest feed the per-device reliability report. `heartbeat_s` tells the
server how often this phone repeats its check-in while in the room (Android: the policy interval; iOS: 0, it cannot in
the background), so it knows when silence means the student left
([07 §4](07-poc-server-and-dashboard.md#4-how-a-status-is-decided)).

**Arriving, staying, leaving (Android).**

1. Each room is judged on the **median of its readings over the last 10 seconds** (at least 3; single readings jump by
   10 dB or more). Only rooms whose median reaches the required signal count (`max(minRssi, roomMinRssi[room])`). The
   median is what the check-in sends as `rssi`, and what the home screen shows as *Signal (10 s median)*, with
   *Counts for check-in* (yes, or the limit it misses), also outside the room, so staff can measure a room.
2. *Wait before checking in*: the first check-in of a visit waits until the room's median has reached the limit for
   `dwellSeconds` without a gap over 15 s. A visit that continues a stay (an accepted check-in less than `stayGapSeconds` ago) does
   not wait. A manual *Check in now* does not wait.
3. While in the room it checks in again every `heartbeatSeconds`.
4. *Leaving*: when the room's median has been below the required signal (or the room unheard) for 60 s, or no campus beacon is heard at all
   for 60 s (AltBeacon region exit; 0.1.6 sets `setRegionExitPeriod` to 60 s, AltBeacon's default is 10 s), it posts
   `POST {apiBaseUrl}/exits` `{ room, observed_at: <last heard> }`, retried after 15, 30 and 60 s without network. Only for
   rooms with an accepted check-in in the last 12 hours. Before 0.1.6 a phone near the room's signal limit missed the
   beacon for 10 s while sitting still, reported leaving, and showed as *left* until its next check-in.

iOS uses the same 10-second median, the room limits and the interval while the app runs, and posts the exit when iOS reports leaving the region
(within its background window). It does not wait before checking in: iOS gives the app about 25 s in the background.

**Signing in registers the phone.** `POST /test-login` sends `device_id` (Android: the app's Android ID, the same after
reinstalling; iOS: identifierForVendor; else a random ID kept in secure storage), `device_model` and `platform`
(`src/services/device.ts`). The server keeps only a hash. Another phone gets the server's message (*registered to
another phone … ask staff*) on the sign-in screen.
Responses are listed in [05](05-server-crm-integration.md#3-api).

**No network when the beacon was heard** (network error, no reply, HTTP 5xx or 408): the native code keeps the check-in
(the first per room, at most 5, stored so it survives the app being closed) and sends the same body again after 15 s,
30 s, then every minute, for up to 9 minutes, adding `"delayed": true`. `observed_at` stays the time it was heard. Any
real answer ends it. The server accepts a delayed code for up to 10 minutes and records the arrival at the time it was
heard ([07 §4](07-poc-server-and-dashboard.md#4-how-a-status-is-decided)). Status shows *Saved · waiting for network*;
`getStatus().pendingCheckins` counts them, and the check-in result carries `queued`, `retryUntil` and `delayed`. On
iOS a retry runs only while iOS lets the app run: right after the failure, when the app opens, or when iOS wakes it for
a region event.

## 5. Screens

| Screen | Contents |
|---|---|
| **Sign in** | Server URL (prefilled from `app.json → extra.defaultApiBaseUrl`), tester ID and access code → `POST /test-login`. A **"Detection-only (mock server)"** switch signs in locally and sets `apiBaseUrl = mock`, so detection reliability can be measured before the server exists. |
| **Permission setup** (modal) | One card per permission, in order: what it is for, its status, an **Allow** button, and **Open Settings** when the OS will not ask again. On iOS the *Always* step appears after *While Using* is granted. On Android the last step, *Run in the background*, asks Android to stop battery-optimising the app. Opens once per launch while anything required is missing. It can be reopened from Status. |
| **Status** (home tab) | A headline (ready / problem), then each **problem** with its fix button (*Fix permissions*, *Open Bluetooth settings*, *Open Location settings*, *Allow* for battery saving, *Start detection*). **Last beacon** (room, code, RSSI, age) · **last server reply** (accepted/rejected, reason, latency, HTTP status) · phone rows: Bluetooth, location, the Android Location switch, precise location, Android Nearby devices, notifications, whether Android lets the app run when closed, detection, region. Buttons: *Check in now*, *Start/Stop detection*, *Permissions*. The tab shows a badge with the number of blocking problems. |
| **Debug log** | Every `ENTER`, `EXIT`, `STATE`, `RANGE`, `CHECKIN`, `ERROR` and `SYSTEM` event with millisecond timestamps, newest first. Filter chips. **Share as CSV** for the test-plan spreadsheet. **Clear**. |
| **Settings** | Account (tester, user ID, mode, server, session expiry, **Sign out**) · beacon settings with validation (campus UUID, min RSSI; the cooldown only without server rules) · the centre's rules when the server sent them (check-in interval, wait before checking in, each room's signal limit, read-only) · this phone's model, OS and app version for test results. Server URL and mock mode are chosen at sign-in. |

**Notifications:** when Bluetooth is off or a required permission is missing, the app shows a
local notification (at most once per problem every 6 hours) and the problem on Status.
Android's native code also notifies when Bluetooth or the Location switch is turned off while
the foreground service runs. iOS cannot observe Bluetooth changes while suspended (see section 7).

## 6. Permissions

| Platform | Permission | Why (shown to the user) | How |
|---|---|---|---|
| iOS | Location **When In Use** → **Always** (`NSLocationWhenInUseUsageDescription`, `NSLocationAlwaysAndWhenInUseUsageDescription`) | Classroom beacons are read through iOS location services. *Always* lets iOS wake the app when you enter a classroom, even if the app is closed. | `expo-location`: foreground, then background. iOS may show "Change to Always Allow" later. |
| iOS | Bluetooth (`NSBluetoothAlwaysUsageDescription`) | Only to show whether Bluetooth is on. Detection itself does not use it. | native `requestBluetoothPermission()` |
| iOS / Android | Notifications | To warn you when Bluetooth is off or a permission is missing. | `expo-notifications` |
| Android 12+ | `BLUETOOTH_SCAN` (**without** `neverForLocation`) | To scan for the classroom beacon. | `PermissionsAndroid` |
| Android | `ACCESS_FINE_LOCATION`, then `ACCESS_BACKGROUND_LOCATION` ("Allow all the time") | Android treats beacon scanning as location. Background access keeps detection working while the app is closed. | `expo-location`. On Android 11+ this opens Settings. |
| Android 13+ | `POST_NOTIFICATIONS` | Needed for the persistent "detection running" notification. | `expo-notifications` |
| Android 6+ | `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | "Run in the background": phones stop battery-optimised apps, and Android 12+ lets only a non-optimised app restart its scanning service while closed. | native `requestIgnoreBatteryOptimizations()` opens the system question |
| Android 14+ | `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION` | Install-time. AltBeacon 2.21.2's own manifest already declares `BeaconService` with `foregroundServiceType="location"`, so no config plugin is needed. | manifest |

`app.json → android.blockedPermissions` removes three permissions the Expo template adds but the
app never uses: `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` and `SYSTEM_ALERT_WINDOW`.
`android.allowBackup: false` keeps the sign-in token out of Android backups (it cannot be copied to another phone).

iOS does **not** need the `location` background mode. Region monitoring works without it, and
leaving it out avoids App Store review friction.

## 7. Platform behaviour and known limits

| | iOS | Android |
|---|---|---|
| Detection while closed | Region monitoring relaunches the app. We range for ≤ 25 s inside a background task, post, then stop. | AltBeacon foreground service (persistent notification), continuous scan cycle of about 1.1 s. |
| Entry latency | Usually seconds. **Exit** detection takes ≥ 30 s, so leave for 2+ minutes in test plan #4. | Seconds while the service runs, plus the 30 s wait before the first check-in. |
| Time in the room | No repeats in the background: the stay lasts until iOS reports leaving (else until class ends). | Repeats every 5 min; an exit is reported 60 s after the room is last heard. |
| Already inside at launch/unlock | `requestState(for:)` on launch; `notifyEntryStateOnDisplay = true` re-checks when the screen turns on. | `didDetermineStateForRegion` on start. |
| Bluetooth off | No beacon events. The state is visible only while the app runs. | Broadcast receiver updates status and posts a notification. Android ends every scan when Bluetooth goes off and does not resume it, so the app restarts the scanner when Bluetooth comes back on. |
| Location switch off | Region monitoring stops. | Android gives the app no beacons (it derives location). Blocking problem on Status, a notification, and a scanner restart when Location comes back on. |
| Scan stopped by Android | — | AltBeacon keeps one scan running (no pause between cycles) and does not notice if Android drops it. `longScanForcingEnabled` makes it replace the scan every 10 minutes. Opening the app restarts the scanner unless the phone is already *inside*. A 15-minute alarm (`WatchdogReceiver`) restarts detection if Android stopped the app. |
| Force-quit | Region monitoring still relaunches the app (iOS 7.1+). | The service stops if the user swipes it away on some OEMs. |
| OEM battery killers | — | The *Run in the background* step turns battery optimisation off. Xiaomi, OnePlus, Vivo, Samsung may still need battery set to "Unrestricted" by hand. Record it in test results. |

## 8. Project layout

```
app/
  app.json · eas.json · package.json · tsconfig.json · eslint.config.js
  modules/ims-beacon/                      local Expo module (autolinked; no config plugin)
    expo-module.config.json                registers the module and the iOS AppDelegate subscriber
    index.ts · src/ImsBeacon.types.ts · src/ImsBeaconModule.ts   (null outside a dev build)
    ios/      ImsBeaconModule.swift            JS API (Expo Modules)
              BeaconController.swift           Core Location monitoring/ranging, Core Bluetooth state, check-in rules
              BeaconSupport.swift              config, Keychain, UserDefaults store, JSONL event log, HTTP client
              ImsBeaconAppDelegateSubscriber.swift   restores monitoring when iOS relaunches the app for a region event
              ImsBeacon.podspec
    android/  build.gradle (AltBeacon 2.21.2) · src/main/AndroidManifest.xml
              src/main/java/expo/modules/imsbeacon/
                ImsBeaconModule.kt   JS API          BeaconController.kt   AltBeacon, foreground service, check-in rules
                BeaconConfig.kt      config + time   BeaconStore.kt        SharedPreferences
                EventLog.kt          JSONL log       CheckinClient.kt      HTTP POST + response parsing
                ImsBeaconPackage.kt  restarts detection on app start and resume
                WatchdogReceiver.kt  15-minute wake-up check that restarts detection after Android stopped the app
  src/
    app/           Expo Router screens: _layout (providers + guards), sign-in, permissions,
                   (tabs)/_layout, (tabs)/index (Status), (tabs)/log, (tabs)/settings
    state/         session.tsx (SecureStore session, AsyncStorage settings) · beacon.tsx (native status, events, log, problems)
    lib/           pure, unit-tested: session.ts (validation, native config) · problems.ts · format.ts (labels, CSV)
    services/      api.ts (test login, rules) · device.ts (phone ID for registration) · permissions.ts · alerts.ts (local notifications, 6 h de-dupe)
    native/        beacon.ts (re-exports the module)
    config/        defaults.ts (from app.json extra)
    components/    ui.tsx (Card, Row, Pill, Button, Field, Notice)
```

## 9. Running it

```bash
cd app
npm install --legacy-peer-deps   # see note below
npm test                         # Jest unit tests
npm run typecheck                # tsc --noEmit
npx expo lint
npx expo prebuild                # generates ios/ and android/ (gitignored, never committed)
npx expo run:android             # or: npx expo run:ios  (needs a Mac; devices need an Apple Developer account)
# Team builds:
npx eas build --profile development --platform all
```

`--legacy-peer-deps`: Expo Router's web dependencies pull in `react-dom 19.3.1`, which wants
`react ^19.3.1`, while Expo SDK 58 pins `react 19.3.0`. The app does not target web, so the
mismatch is harmless. Remove the flag once Expo ships matching versions.

To try the screens without a server, choose **Detection-only (mock server)** at sign-in.
The simulator and emulator cannot see real beacons. Use physical phones.
