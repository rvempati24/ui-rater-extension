#!/usr/bin/env bash
#
# LOCAL DEVELOPMENT launcher — for researchers/developers, not participants.
#
# Participants don't run anything: the collection server lives on the VPS and its
# URL is compiled into the extension (extension/config.js). Use this only to run
# the stack on your own machine while developing.
#
# Starts the collection server on :3000. The local website-server (:4173) and the
# synthetic-site build only start when the synthetic provider needs them
# (local / huggingface); with the VPS (mind2web) provider they're skipped.
#
#   ./start-study.sh
#
# To point the extension at your local server instead of the VPS, temporarily
# edit UI_RATER_SERVER in extension/config.js and reload the extension.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# Load dev config (provider, VPS URL, …) and export it so both this script and
# the collection server inherit it — no manual `export` needed.
if [ -f study.env ]; then
  set -a; . ./study.env; set +a
fi

blue()  { printf "\033[1;34m[dev]\033[0m %s\n" "$*"; }
green() { printf "\033[1;32m%s\033[0m\n" "$*"; }
red()   { printf "\033[1;31m%s\033[0m\n" "$*" >&2; }

# --- Prerequisites --------------------------------------------------------
command -v node >/dev/null 2>&1 || { red "Node.js is required (v20 or v22): https://nodejs.org"; exit 1; }
command -v npm  >/dev/null 2>&1 || { red "npm is required (ships with Node.js)."; exit 1; }

# --- Dependencies ---------------------------------------------------------
if [ ! -x node_modules/.bin/tsx ]; then
  blue "Installing workspace dependencies (first run only)…"
  npm install
fi
if [ ! -d server/node_modules/next ]; then
  blue "Installing server dependencies (first run only)…"
  npm install --prefix server
fi

PROVIDER="${SYNTHETIC_WEBSITE_PROVIDER:-local}"
NEED_WEBSITE_SERVER=false
case "$PROVIDER" in
  local|huggingface) NEED_WEBSITE_SERVER=true ;;
esac

export UI_RATER_REPO_DIR="$ROOT"
mkdir -p .study-logs data/participants data/recordings
PIDS=()

# --- Collection server (always) ------------------------------------------
blue "Starting collection server  → http://localhost:3000   (synthetic provider: $PROVIDER)"
( cd server && npm run dev ) > .study-logs/collection.log 2>&1 &
PIDS+=("$!")

# --- Local website-server + synthetic build (only when needed) -----------
if $NEED_WEBSITE_SERVER; then
  blue "Building local synthetic websites…"
  npm --prefix server run build:synthetic-websites >/dev/null
  blue "Starting website-server     → http://127.0.0.1:4173"
  npm run dev:website > .study-logs/website.log 2>&1 &
  PIDS+=("$!")
else
  blue "Provider '$PROVIDER' hosts sites elsewhere — skipping local website-server + synthetic build."
fi

cleanup() {
  echo
  blue "Stopping servers…"
  kill "${PIDS[@]}" 2>/dev/null || true
  wait "${PIDS[@]}" 2>/dev/null || true
  blue "Stopped."
}
trap cleanup EXIT INT TERM

any_dead() { for p in "${PIDS[@]}"; do kill -0 "$p" 2>/dev/null || return 0; done; return 1; }

# --- Wait for health ------------------------------------------------------
wait_for() {
  local url="$1" name="$2" tries=90
  until curl -sf -o /dev/null "$url" 2>/dev/null; do
    tries=$((tries - 1))
    [ "$tries" -le 0 ] && { red "$name did not come up. Check .study-logs/ for details."; exit 1; }
    any_dead && { red "A server exited early. Check .study-logs/ for details."; exit 1; }
    sleep 1
  done
}

blue "Waiting for servers to be ready…"
wait_for "http://localhost:3000" "Collection server"
$NEED_WEBSITE_SERVER && wait_for "http://127.0.0.1:4173/api/v1/health/live" "Website server"

green ""
green "════════════════════════════════════════════════════════════════"
green "  Local dev servers are running."
green "════════════════════════════════════════════════════════════════"
printf '\n  Collection server : http://localhost:3000   (tasks, traces, recordings)\n'
printf '  Store             : %s/data/participants/\n' "$ROOT"
if $NEED_WEBSITE_SERVER; then
  printf '  Website server    : http://127.0.0.1:4173   (hosts local synthetic sites)\n'
elif [ "$PROVIDER" = "mind2web" ]; then
  printf '  Synthetic sites   : hosted remotely via %s\n' "${MIND2WEB_API_URL:-<set MIND2WEB_API_URL>}"
fi
cat <<EOF

  To exercise the extension against THIS server rather than the VPS:
    1. Edit  extension/config.js  →  UI_RATER_SERVER = 'http://localhost:3000'
    2. Reload the extension at  chrome://extensions/
    3. Use a T00x test ID from  server/config/participants.json
    4. Revert config.js before committing.

  Logs: .study-logs/
  Press Ctrl+C to stop.

EOF

# Keep running until interrupted; exit if any server dies.
while ! any_dead; do sleep 2; done
red "A server stopped unexpectedly. Check .study-logs/ for details."
