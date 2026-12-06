# IMS Bluetooth attendance: prototype

Each classroom gets an ESP32 beacon. It broadcasts the room ID and a code that changes every
30 seconds. The student app hears the beacon and posts a check-in. The server accepts it only
if the code matches the room's secret key for the current time. Phase 1 is an internal test
of how reliably detection works. Phase 2 turns accepted check-ins into CRM attendance.

```
ESP32 iBeacon (room)  ──BLE──▶  phone app (native module)  ──HTTPS──▶  CRM API beacon module  ──▶  CRM attendance (Phase 2)
UUID=campus, major=room,        detects, picks the strongest          checks HMAC code (±1 slot),
minor=HMAC code / 30 s          beacon, posts, logs                   rate-limits, stores, exports
```

**Proof of concept (now):** `server/` stands in for the CRM module, with its own new MongoDB database, and
`dashboard/` shows staff who is present, late and absent, live, as students walk through the gate. See
[docs/07](docs/07-poc-server-and-dashboard.md). To run it on a server, so phones connect from anywhere:
[docs/08](docs/08-deploy.md) (Docker, one command).

## Contents

| Path | What it is |
|---|---|
| [docs/03-beacon-firmware.md](docs/03-beacon-firmware.md) | ESP32 hardware, PlatformIO setup, iBeacon frame, code derivation, time sync, serial provisioning |
| [docs/04-mobile-app.md](docs/04-mobile-app.md) | React Native app: stack, native module API, payload, screens, permissions, platform limits, how to run |
| [docs/06-test-plan-and-rollout.md](docs/06-test-plan-and-rollout.md) | Device tests 1–10, results template, phases 0–3, out of scope |
| [docs/07-poc-server-and-dashboard.md](docs/07-poc-server-and-dashboard.md) | **POC:** run the server and dashboard, demo script, real ESP32 + phone setup, status rules, API, limits |
| [docs/08-deploy.md](docs/08-deploy.md) | **Deploy on a server** with Docker Compose (app + MongoDB, optional HTTPS), first use, backups, troubleshooting |
| [docs/09-vercel-render.md](docs/09-vercel-render.md) | **Free hosting:** dashboard on Vercel, server on Render, database on MongoDB Atlas, step by step |
| [render.yaml](render.yaml), [dashboard/vercel.json](dashboard/vercel.json) | Render Blueprint for the server; Vercel config that forwards `/api` to Render |
| [Dockerfile](Dockerfile), [docker-compose.yml](docker-compose.yml), [.env.example](.env.example) | Server image (API + built dashboard) and the production stack |
| [docs/test-vectors.json](docs/test-vectors.json) | Shared test vectors for the rotating code. Firmware, app and server must all reproduce them. |
| [tools/rotating-code/](tools/rotating-code) | Reference implementation of the rotating code (Node), the vector generator, and tests |
| [app/](app) | Expo SDK 58 app with the local `ims-beacon` native module (Swift + Kotlin) |
| [firmware/](firmware) | ESP32 beacon firmware (PlatformIO). Connect, flash and provision: [03 §8](docs/03-beacon-firmware.md#8-connect-flash-and-provision) |
| [server/](server) | POC server: Express 5 + MongoDB (Mongoose 9). Phone check-ins, attendance rules, staff API, live events, demo simulator |
| [dashboard/](dashboard) | Staff dashboard: React 19 + Vite + Tailwind 4. Today (live), Students, student page, Reports, Gates, Settings |
| [tools/provision-beacon.ps1](tools/provision-beacon.ps1) | Windows: set up an ESP32 over USB (room, key, Wi-Fi, time) |
| [tools/expose-server.ps1](tools/expose-server.ps1) | Windows: let phones on the same Wi-Fi reach the server inside WSL |
| [tools/laptop-server.sh](tools/laptop-server.sh) | Laptop as the server: local server + MongoDB, reachable through the Vercel address via a Cloudflare tunnel ([09](docs/09-vercel-render.md#laptop-as-the-server-no-render-no-atlas)) |

The internal design documents (01 analysis, 02 architecture, 05 CRM integration) are not in this repository; other
documents still refer to them by number.

## Quick start

```bash
# POC: server + dashboard on http://localhost:4000 (sign in admin@ims.local / admin123)
cd server && npm install
npm run mongo && npm run reset && npm run dev       # empty, for a real test (npm run seed = demo data); docs/07 §1
cd ..

# Rotating-code reference and vectors
node --test tools/rotating-code/rotatingCode.test.mjs
node tools/rotating-code/generateVectors.mjs        # rewrites docs/test-vectors.json

# Firmware (details in docs/03-beacon-firmware.md §8)
cd firmware && pio test -e native && pio run    # host tests, then build for the ESP32
cd ..

# App (details in docs/04-mobile-app.md §9)
cd app
npm install --legacy-peer-deps
npm test && npm run typecheck && npx expo lint
npx expo run:android                                # physical phone; needs Android SDK + JDK 17
```

Choose **Detection-only (mock server)** at sign-in to measure detection before the server exists.

## Deploy on a server

```bash
git clone https://github.com/Shiva-prog-tech/attendance-system.git && cd attendance-system
cp .env.example .env        # set ADMIN_PASSWORD, PUBLIC_URL (and DOMAIN for HTTPS)
docker compose --profile https up -d --build      # or without --profile https: plain http on port 4000
```

Staff open `PUBLIC_URL` in any browser, phone included. Students type `PUBLIC_URL` as the Server address in the app.
Details: [docs/08](docs/08-deploy.md).

Free hosting instead (no server of your own): dashboard on Vercel, server on Render, database on MongoDB Atlas.
Step by step: [docs/09](docs/09-vercel-render.md). Or keep the server and database on the laptop and reach it
through the Vercel address: `bash tools/laptop-server.sh` ([09, "Laptop as the server"](docs/09-vercel-render.md#laptop-as-the-server-no-render-no-atlas)).

## Download the app

GitHub builds the phone app on every push to `main` that changes `app/` ([workflow](.github/workflows/app-build.yml),
about 30 minutes) and publishes it on the release page
[app-latest](https://github.com/Shiva-prog-tech/attendance-system/releases/tag/app-latest):

- **Android:** `ims-attendance-<version>.apk`. Open it on the phone.
- **iPhone:** `ims-attendance-<version>-ios-unsigned.ipa`. iPhones only install apps signed with an Apple ID, so sign and
  install it from a Windows PC with Sideloadly and your own Apple ID (steps on the release page). With a free Apple ID
  it works for 7 days at a time on your own iPhone. For students' iPhones, use TestFlight (Apple Developer Program,
  US$99/year).

## Build a release APK

Needs the Android SDK and JDK 17. To pre-fill the server address, set `expo.extra.defaultApiBaseUrl` in
`app/app.json` first (for example `https://attendance.example.com`).

```bash
cd app
CI=1 npx expo prebuild -p android --clean
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
# -> app/android/app/build/outputs/apk/release/app-release.apk
```

The APK allows plain `http://` so it can talk to a laptop on the local network; with an HTTPS server that is unused.

## Status (2026-12-06)

| Part | State |
|---|---|
| Documents | 03, 04 and 06–08 are here. 01, 02 and 05 are internal and not published. |
| Rotating code reference + vectors | Done. 5 tests pass. |
| App: JS/TS (screens, state, permissions, alerts, log export) | Done. 35 unit tests pass. `tsc`, ESLint and `expo-doctor` (20/20) are clean. |
| App: Android native module (Kotlin, AltBeacon) | Compiles. The release APK runs on the Android 16 emulator: mock sign-in, permissions, and detection starts (AltBeacon foreground service running). Not yet tested with a real beacon. |
| App: iOS native module (Swift, Core Location) | Compiles: the Release build on GitHub's macOS runner succeeds (unsigned IPA, iOS 16.4+, on the app-latest release). **Not yet run on an iPhone.** |
| ESP32 firmware | v0.1.1. 4 host tests pass, including all 10 shared vectors. Flashed and boots on an ESP32-D0WD-V3 board. **Advertising not yet confirmed with a phone.** |
| POC server (`server/`) | Done. 17 tests pass (vectors, status rules, phone-access parsers, HTTP API against a real MongoDB, live events, staff sign-in limit). Phone login and a live-code check-in tested end to end against the running server. |
| POC dashboard (`dashboard/`) | Done. Typecheck and build clean. Checked page by page in headless Chromium at desktop and phone sizes, with live simulated arrivals. |
| App changes for the POC | Student ID wording, Server address accepts `192.168.1.40`, a hosted name (`attendance-system-ashen-phi.vercel.app`, https) or a full URL, clear sign-in errors, allows `http://` on the local network. v0.1.1 pre-fills the Vercel address; signs in on the Android emulator through Vercel. Typecheck, 41 tests and lint clean. |
| Server deployment | Dockerfile + Compose (app, MongoDB, optional Caddy HTTPS). Image built and run locally; HTTPS profile not tested (needs a real domain). |
| CRM `beacon` module | Specified in the internal document 05. Not written yet (the POC server implements the same phone API). |

## Next steps

1. Run the real end-to-end check in docs/07 §3: provision the ESP32 from the Gates page, sign in on a phone, walk past it.
2. Build and run the iOS app on an iPhone (needs a Mac or EAS Build and an Apple Developer account).
3. Add the `beacon` module to the CRM API from 05, starting with `POST /checkins` and `/test-login`.
4. Run test plan 1–10 (06) with real beacons and record results per device.
