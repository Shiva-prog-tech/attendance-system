#!/usr/bin/env bash
# Laptop as the server: run the attendance server on this computer with its local MongoDB, make it reachable from
# the internet through a free Cloudflare quick tunnel, and point the Vercel dashboard's /api at that tunnel.
# Staff and phones keep using the Vercel address, on any network. Ctrl+C stops the server and the tunnel.
#
#   bash tools/laptop-server.sh
#
# Needs: your own ADMIN_PASSWORD in server/.env, and this computer signed in to Vercel (cd dashboard && npx vercel login).
# Back to the Render server later: cd dashboard && npx vercel --prod   (uses dashboard/vercel.json).
# Details: docs/09-vercel-render.md, "Laptop as the server".
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
VERCEL_URL=${VERCEL_URL:-https://attendance-system-ashen-phi.vercel.app}
PORT=${PORT:-4000}
CLOUDFLARED=$(command -v cloudflared || echo "$HOME/.local/bin/cloudflared")
LOGS="$ROOT/server/.data"
mkdir -p "$LOGS"

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# 1. Your own staff password: the server is about to be reachable from the internet.
#    (The server itself also refuses to start with admin123 once it has a public address.)
pw=${ADMIN_PASSWORD:-$(grep -E '^ADMIN_PASSWORD=' "$ROOT/server/.env" 2>/dev/null | tail -1 | cut -d= -f2- || true)}
[[ -n "$pw" && "$pw" != admin123 ]] ||
  fail "Set your own staff password first: add a line ADMIN_PASSWORD=your-long-password to server/.env (not admin123)."
unset pw

# 2. The port must be free (npm run dev uses 4000 too).
if curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/api/health"; then
  fail "Something already answers on port $PORT. Stop it first (Ctrl+C in the window running npm run dev), or run with PORT=4100."
fi

# 3. Cloudflare's tunnel program (one file, no account needed).
if [[ ! -x "$CLOUDFLARED" ]]; then
  say "Installing cloudflared into ~/.local/bin"
  mkdir -p "$HOME/.local/bin"
  curl -fsSL -o "$HOME/.local/bin/cloudflared" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
  chmod +x "$HOME/.local/bin/cloudflared"
  CLOUDFLARED="$HOME/.local/bin/cloudflared"
fi

pids=()
cleanup() {
  trap - EXIT INT TERM
  [[ ${#pids[@]} -gt 0 ]] && kill "${pids[@]}" 2>/dev/null
  wait 2>/dev/null || true
  printf '\nStopped. Until you start this again, the Vercel site shows "Cannot reach the attendance server".\n'
}
trap cleanup EXIT INT TERM

# 4. MongoDB (local, unchanged) and the server.
say "Starting MongoDB and the server on port $PORT"
npm --prefix "$ROOT/server" run --silent mongo
npm --prefix "$ROOT/server" run --silent build
(cd "$ROOT/server" && NODE_ENV=production PUBLIC_URL="$VERCEL_URL" PORT="$PORT" exec node dist/index.js) >"$LOGS/laptop-server.log" 2>&1 &
pids+=($!)
for _ in $(seq 1 60); do
  curl -s -m 2 "http://127.0.0.1:$PORT/api/health" | grep -q '"db":"up"' && break
  kill -0 "${pids[0]}" 2>/dev/null || { cat "$LOGS/laptop-server.log"; fail "The server stopped (log above)."; }
  sleep 0.5
done
curl -s -m 2 "http://127.0.0.1:$PORT/api/health" | grep -q '"db":"up"' || fail "The server did not start. See server/.data/laptop-server.log"

# 5. The tunnel: a new https://….trycloudflare.com address on every start.
say "Opening a Cloudflare tunnel"
"$CLOUDFLARED" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$LOGS/tunnel.log" 2>&1 &
pids+=($!)
TUNNEL=""
for _ in $(seq 1 60); do
  TUNNEL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | grep -v '^https://api\.' | head -1 || true)
  [[ -n "$TUNNEL" ]] && break
  sleep 1
done
[[ -n "$TUNNEL" ]] || { tail -20 "$LOGS/tunnel.log"; fail "No tunnel address after 60 seconds (log above). Check the internet connection or the VPN."; }
for _ in $(seq 1 30); do
  curl -s -m 5 "$TUNNEL/api/health" | grep -q '"db":"up"' && break
  sleep 2
done
echo "   $TUNNEL"

# 6. Vercel: same dashboard, /api forwarded to the tunnel instead of Render (dashboard/vercel.json is not changed).
say "Pointing the Vercel dashboard at the tunnel (about a minute)"
mkdir -p "$ROOT/dashboard/.vercel"
node -e '
  const fs = require("fs");
  const [src, tunnel, out] = process.argv.slice(1);
  const cfg = JSON.parse(fs.readFileSync(src, "utf8"));
  for (const r of cfg.rewrites ?? []) if (/^https?:\/\//.test(r.destination)) r.destination = r.destination.replace(/^https?:\/\/[^/]+/, tunnel);
  fs.writeFileSync(out, JSON.stringify(cfg, null, 2));
' "$ROOT/dashboard/vercel.json" "$TUNNEL" "$ROOT/dashboard/.vercel/laptop.json"
(
  cd "$ROOT/dashboard"
  [[ -f .vercel/project.json ]] || npx --yes vercel@latest link --yes --project attendance-system
  npx --yes vercel@latest deploy --prod --yes --local-config .vercel/laptop.json
) >"$LOGS/vercel-deploy.log" 2>&1 ||
  { tail -20 "$LOGS/vercel-deploy.log"; fail "Vercel deploy failed (log above). Signed in? Run: cd dashboard && npx vercel login"; }
ok=""
for _ in $(seq 1 20); do
  curl -s -m 10 "$VERCEL_URL/api/health" | grep -q '"db":"up"' && ok=1 && break
  sleep 3
done
[[ -n "$ok" ]] || echo "   Warning: $VERCEL_URL/api/health does not answer yet; try it in a minute."

say "Ready"
cat <<EOF
   Staff dashboard  $VERCEL_URL   (any browser, phones too)
   Phone app        Server address: $VERCEL_URL
   On this laptop   http://localhost:$PORT
   Tunnel           $TUNNEL   (new on every start; this script updates Vercel)
   Logs             server/.data/laptop-server.log, server/.data/tunnel.log

Keep this window open and the laptop awake. Ctrl+C stops the server and the tunnel.
EOF
wait -n "${pids[@]}" || true
echo "The server or the tunnel stopped: see server/.data/laptop-server.log and server/.data/tunnel.log"
