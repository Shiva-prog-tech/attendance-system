# 08 · Deploy on a server

Run the attendance server on a real server, so phones reach it from anywhere through one address instead of a laptop
on the same Wi-Fi. Staff open the same address in any browser, including on their phone.

```
                     ┌──────────── server (Docker) ─────────────┐
phone app  ──HTTPS──▶│  caddy (optional, automatic certificate) │
staff browser ──────▶│    └─▶ app: phone API + staff dashboard   │──▶ mongo (not reachable from outside)
                     └──────────────────────────────────────────┘
ESP32 beacon at the gate: no network needed. It only advertises; staff set it up by Bluetooth Sync from the dashboard.
```

## 1. What you need

- A Linux server (any VPS: 1 vCPU, 1 GB RAM is enough) with [Docker](https://docs.docker.com/engine/install/) and
  the Compose plugin.
- For HTTPS (recommended): a domain or subdomain whose DNS **A record** points at the server, and ports **80** and
  **443** open. Without a domain the app runs on plain http on port **4000**.

## 2. Install

```bash
git clone https://github.com/Shiva-prog-tech/attendance-system.git
cd attendance-system
cp .env.example .env
nano .env
```

Set at least:

| Setting | Example | Why |
|---|---|---|
| `ADMIN_PASSWORD` | a long password | Staff sign-in. The server refuses to start with the demo password `admin123` |
| `PUBLIC_URL` | `https://attendance.example.com` or `http://203.0.113.10:4000` | The address students type into the app, shown on the dashboard |
| `DOMAIN` | `attendance.example.com` | Only for HTTPS: the name Caddy gets a certificate for |

Then start it, either way:

```bash
docker compose --profile https up -d --build   # A. HTTPS on your domain (recommended)
docker compose up -d --build                   # B. plain http on port 4000 (testing only)
```

Check that it runs:

```bash
docker compose ps                                  # app and mongo "healthy"
curl -s http://localhost:4000/api/health           # {"success":true,...,"db":"up"}
```

Open the server's firewall for the ports you use (80 + 443, or 4000). On a cloud VM that is usually a
"security group" or "firewall rule" in the provider's console.

## 3. First use

1. Open `PUBLIC_URL` in a browser (a phone works too) and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
   The database starts empty; the Today page shows the *Get ready* steps.
2. **Gates → Add gate** (for example *Main Gate*). The room key stays on the server.
3. Power the ESP32 at the gate (flashed once with firmware 0.2.0 or later, docs/03 §8). Near it, in Chrome or Edge on
   a laptop or an Android phone, open the dashboard at its `https://` address, **Gates → Sync → Choose beacon** and
   pick `IMS-xxxx`. The beacon needs no Wi-Fi or server address: it only broadcasts its rotating code.
4. **Students → Add student** for each student. Hand out the 6-digit access codes.
5. On each phone: install the app, type the **Server address** = your `PUBLIC_URL`
   (`https://attendance.example.com`, with `https://`), the student ID and the code. Allow Nearby devices,
   Location *all the time* and Notifications.
6. Walk past the beacon: the student appears on the Today page within seconds, also on the phone browser of a
   staff member who has the dashboard open.

To give students an app with the server already filled in, set `expo.extra.defaultApiBaseUrl` in `app/app.json` to
your `PUBLIC_URL` and rebuild the APK (see the README, "Build a release APK").

## 4. Run it

| Task | Command (in the `attendance-system` folder) |
|---|---|
| Logs | `docker compose logs -f app` |
| Update to the latest code | `git pull && docker compose --profile https up -d --build` |
| Restart | `docker compose restart app` |
| Back up the database | `docker compose exec -T mongo mongodump --archive --db ims_attendance_poc > backup-$(date +%F).archive` |
| Restore a backup | `docker compose exec -T mongo mongorestore --archive --drop < backup-2026-12-06.archive` |
| Empty the database (keeps one gate, "Main Gate") | `docker compose exec app node server/dist/reset.js` |
| Stop | `docker compose down` (data stays in the `mongo-data` volume; `down -v` deletes it) |

## 5. Security notes

- Use HTTPS (option A). On plain http, staff passwords and student sign-in tokens cross the network unencrypted.
  The staff cookie is marked Secure automatically when `PUBLIC_URL` starts with `https://`.
- MongoDB has no port published; only the app container reaches it.
- `DEMO_MODE` stays `false` on a server, so nobody can simulate arrivals.
- Bluetooth Sync needs the dashboard on `https://` (browsers allow Web Bluetooth only there and on localhost).
- **Back up the database.** It holds the beacon signing key (collection `server_secrets`) that every beacon trusts
  after its first Sync. If the key is lost, each beacon must be factory-reset (BOOT button 10 s) and synced again.
  To keep the same key on a new database, copy it into `BEACON_SIGNING_KEY` in `.env` (64 hex characters).
- POC limits from 07 §7 still apply: one staff login, gate keys stored in the database unencrypted, presence is the
  phone's and not the person's.

## 6. If something is wrong

| Symptom | Fix |
|---|---|
| `app` keeps restarting | `docker compose logs app`. "Refusing to start: set ADMIN_PASSWORD" means `.env` still has `admin123` or no password |
| `mongo` exits at once, log mentions AVX | The VM's CPU is too old for MongoDB 5 and later; choose a newer VM type |
| Sign-in on the dashboard goes back to the login page | `PUBLIC_URL` says `https://` but you opened the site over `http://` (or the other way round) |
| Caddy cannot get a certificate | The domain's A record must point at this server, and ports 80 and 443 must be open |
| Phone app: "Cannot reach …" | Open `PUBLIC_URL` in the phone's browser. If that fails too, it is the firewall or DNS, not the app |
| Phone app: "not the attendance server" | The Server address is wrong; copy it from the dashboard (Settings → Phone access) |
