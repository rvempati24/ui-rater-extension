#!/usr/bin/env bash
#
# One-command launcher for the UI Rater study.
# Starts the collection server (:3000) and the website-server (:4173), building
# whatever they need first. Press Ctrl+C to stop both.
#
#   ./start-study.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

blue()  { printf "\033[1;34m[study]\033[0m %s\n" "$*"; }
green() { printf "\033[1;32m%s\033[0m\n" "$*"; }
red()   { printf "\033[1;31m%s\033[0m\n" "$*" >&2; }

# --- Prerequisites --------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  red "Node.js is required (v20 or v22). Install it from https://nodejs.org and re-run."
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  red "npm is required (ships with Node.js)."
  exit 1
fi

# --- Dependencies ---------------------------------------------------------
if [ ! -x node_modules/.bin/tsx ]; then
  blue "Installing workspace dependencies (first run only)…"
  npm install
fi
if [ ! -d server/node_modules/next ]; then
  blue "Installing server dependencies (first run only)…"
  npm install --prefix server
fi

# --- Build the local synthetic websites -----------------------------------
blue "Building local synthetic websites…"
npm --prefix server run build:synthetic-websites >/dev/null

# --- Start the servers ----------------------------------------------------
export UI_RATER_REPO_DIR="$ROOT"
mkdir -p .study-logs

blue "Starting collection server  → http://localhost:3000"
( cd server && npm run dev ) > .study-logs/collection.log 2>&1 &
COLLECTION_PID=$!

blue "Starting website-server     → http://127.0.0.1:4173"
npm run dev:website > .study-logs/website.log 2>&1 &
WEBSITE_PID=$!

cleanup() {
  echo
  blue "Stopping servers…"
  kill "$COLLECTION_PID" "$WEBSITE_PID" 2>/dev/null || true
  wait "$COLLECTION_PID" "$WEBSITE_PID" 2>/dev/null || true
  blue "Stopped."
}
trap cleanup EXIT INT TERM

# --- Wait for health ------------------------------------------------------
wait_for() {
  local url="$1" name="$2" tries=90
  until curl -sf -o /dev/null "$url" 2>/dev/null; do
    tries=$((tries - 1))
    if [ "$tries" -le 0 ]; then
      red "$name did not come up. Check .study-logs/ for details."
      exit 1
    fi
    if ! kill -0 "$COLLECTION_PID" 2>/dev/null || ! kill -0 "$WEBSITE_PID" 2>/dev/null; then
      red "A server exited early. Check .study-logs/ for details."
      exit 1
    fi
    sleep 1
  done
}

blue "Waiting for servers to be ready…"
wait_for "http://localhost:3000" "Collection server"
wait_for "http://127.0.0.1:4173/api/v1/health/live" "Website server"

green ""
green "════════════════════════════════════════════════════════════════"
green "  Study servers are running."
green "════════════════════════════════════════════════════════════════"
cat <<EOF

  Collection server : http://localhost:3000   (tasks, traces, recordings)
  Website server    : http://127.0.0.1:4173   (hosted synthetic sites)

  Load the Chrome extension (one-time):
    1. Open  chrome://extensions/
    2. Turn on  Developer mode  (top-right)
    3. Click  Load unpacked  and select this folder:
         $ROOT
       (the repo root — not the extension/ subfolder)
    4. Pin the "UI Rater" icon to the toolbar.

  Run the study:
    • Open the extension, set Server URL to  http://localhost:3000
    • Enter a Participant ID (e.g. P001) and Load Tasks
    • "Real Webs" uses live sites; "Synthetic Webs" uses the hosted sites

  Logs: .study-logs/collection.log , .study-logs/website.log

  Press Ctrl+C to stop both servers.

EOF

# Keep running until interrupted; exit if either server dies.
while kill -0 "$COLLECTION_PID" 2>/dev/null && kill -0 "$WEBSITE_PID" 2>/dev/null; do
  sleep 2
done
red "A server stopped unexpectedly. Check .study-logs/ for details."
