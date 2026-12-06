# 09 · Deploy: dashboard on Vercel, server on Render

Free hosting for testing: the staff dashboard on **Vercel**, the server on **Render**, the database on
**MongoDB Atlas**. Everyone (staff browsers, the phone app) uses **one address**, the Vercel one: Vercel forwards
every `/api/...` request to Render (`dashboard/vercel.json`), so sign-in cookies work in every browser, iPhone
Safari included.

```
staff browser / phone app ──https──▶ Vercel  (dashboard files)
                                       └─ /api/* ──▶ Render (server/) ──▶ MongoDB Atlas
```

You need three free accounts. Sign up to Vercel and Render **with GitHub**, so they can see the
`Shiva-prog-tech/attendance-system` repo. About 20 minutes the first time.

## A. Database: MongoDB Atlas

1. Go to <https://cloud.mongodb.com>, sign up, and create a cluster: **M0 (Free)**, provider AWS, region
   **Singapore (ap-southeast-1)** (close to the Render server).
2. **Database Access → Add New Database User**: choose *Password*, let it autogenerate one, and copy the user name and
   password. Role: *Read and write to any database*.
3. **Network Access → Add IP Address → Allow access from anywhere** (`0.0.0.0/0`). Render's free servers have no
   fixed address.
4. **Clusters → Connect → Drivers**: copy the connection string and complete it with your password and the database
   name `ims_attendance_poc`:
   ```
   mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/ims_attendance_poc?retryWrites=true&w=majority
   ```
   If the password contains `@ : / ? #`, replace those characters with `%40 %3A %2F %3F %23`.

## B. Server: Render

1. Open <https://render.com/deploy?repo=https://github.com/Shiva-prog-tech/attendance-system> (or
   <https://dashboard.render.com> → **New → Blueprint** → choose **attendance-system**). Render reads
   `render.yaml` and shows one web service, **shiva-attendance-api**.
2. Fill in the two values it asks for:
   - `ADMIN_PASSWORD`: your own long password for the dashboard (`admin123` is refused).
   - `MONGO_URL`: the connection string from A4.

   `PUBLIC_URL` is already set in `render.yaml` to the Vercel address (`https://attendance-system-ashen-phi.vercel.app`).
3. **Apply**. The first build takes about 3 minutes. Then open
   `https://shiva-attendance-api.onrender.com/api/health`. It must show `"db":"up"`.
4. Check the service's address at the top of its Render page. **If it is not exactly
   `https://shiva-attendance-api.onrender.com`** (Render adds a suffix when a name is taken), put the real address
   into `dashboard/vercel.json`, the line with `onrender.com`, then commit and push.

## C. Dashboard: Vercel

1. Go to <https://vercel.com/new> → **Import** **attendance-system**.
2. **Root Directory → Edit → `dashboard`**. Vercel detects Vite; leave the build settings as they are.
3. **Deploy**. After about a minute you get an address such as `https://attendance-system-abc.vercel.app`.
4. Open it, on a phone too, and sign in with `admin@ims.local` and your `ADMIN_PASSWORD`.

## D. Connect them

`render.yaml` already sets `PUBLIC_URL` to `https://attendance-system-ashen-phi.vercel.app`. Only if your Vercel
address is different: change that line in `render.yaml` and push (or Render → **shiva-attendance-api → Environment**
→ `PUBLIC_URL`, without a trailing slash → **Save**; Render restarts the server in about 1 minute). The dashboard's
**Settings → Phone access** shows this address as the one students type.

## E. Test with phones

1. Dashboard: **Students → Add student** (note the code), then **Gates → Add gate** and set up the ESP32 with the
   command it shows (07 §3 step 2, from a laptop with the ESP32 on USB).
2. Phone app: **Server address** = the Vercel address (`https://attendance-system-abc.vercel.app`), then the student
   ID and code. To give students an APK with the address already filled in, set `expo.extra.defaultApiBaseUrl` in
   `app/app.json` and rebuild (README, "Build a release APK").
3. Walk past the beacon: the student appears on the dashboard within seconds, on any network (Wi-Fi or mobile data).

## Laptop as the server (no Render, no Atlas)

To test now, without Render or Atlas, the server and database can stay on the laptop: `tools/laptop-server.sh` runs the
server with the laptop's own MongoDB and makes it reachable through a free **Cloudflare quick tunnel**. Then the script
points the Vercel dashboard's `/api` at that tunnel. Staff and phones use the same Vercel address as above, on
any network.

```
staff browser / phone app ──https──▶ Vercel ── /api/* ──▶ Cloudflare tunnel ──▶ laptop: server (port 4000) ──▶ local MongoDB
```

Once:

1. Put your own staff password in `server/.env` (one line, `ADMIN_PASSWORD=your-long-password`). The server is about to be
   reachable from the internet, so it refuses to start with `admin123`.
2. Sign this computer in to Vercel: `cd dashboard && npx vercel login` (already done if you deployed from here).

Each time:

```bash
# stop npm run dev first (Ctrl+C in its window): both use port 4000
bash tools/laptop-server.sh
```

The first run downloads `cloudflared` (one file, no account) into `~/.local/bin`. The script starts MongoDB and
the server, opens the tunnel, redeploys Vercel with the tunnel address (`dashboard/vercel.json` itself is not
changed) and prints **Ready**. Keep the window open and the laptop awake; **Ctrl+C** stops the server and the tunnel.

- The tunnel address is new on every start. The script redeploys Vercel each time (about a minute), so the
  address staff and phones use never changes.
- Quick tunnels hold back the dashboard's live stream. The dashboard notices within 5 seconds and asks for new
  check-ins every 3 seconds instead, so arrivals appear within a few seconds rather than at once.
- While the script is not running, the Vercel site shows *Cannot reach the attendance server*.
- Wrong staff passwords: after 10 in 15 minutes, staff sign-in is blocked for the rest of those 15 minutes
  (or until the server restarts).
- Back to Render later: `cd dashboard && npx vercel --prod` deploys with `dashboard/vercel.json` again (or push to
  GitHub, if the Vercel project is connected to it).
- Logs: `server/.data/laptop-server.log`, `server/.data/tunnel.log`, `server/.data/vercel-deploy.log`.

## Good to know

- **Free Render servers sleep** after 15 minutes without requests and take about 50 seconds to wake. The first
  sign-in after a break can fail with "did not answer within 15 seconds": wait a minute and try again. To keep it
  awake, a free monitor such as UptimeRobot can open `https://shiva-attendance-api.onrender.com/api/health` every
  10 minutes.
- **Updates deploy themselves**: every `git push` to `main` rebuilds Render and Vercel.
- **Live updates** go through Vercel's forwarding. If Vercel closes a long connection, the dashboard reconnects by
  itself within a few seconds (the badge shows *Reconnecting…* briefly).
- **Logs**: Render → service → *Logs*. Vercel → project → *Deployments*.
- Same limits as the POC (07 §7). The data lives in your Atlas cluster; delete the cluster to remove it.
