#!/usr/bin/env bash
# Shows the daemon starts and stops with the app. Linux; needs xvfb-run and a built app (make desktop-build, or
# `cargo build` in src-tauri). Uses its own MANTA_HOME and port, never ~/.manta.
set -euo pipefail
APP="${1:-$(dirname "$0")/../src-tauri/target/release/manta-desktop}"
PORT="${MANTA_PORT:-7798}"
HOME_DIR="$(mktemp -d)"
export MANTA_REPO="${MANTA_REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"
export MANTA_HOME="$HOME_DIR" MANTA_PORT="$PORT" MANTA_URL="http://127.0.0.1:$PORT" MANTA_NGINX=off
export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1
up() { curl -fs "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }
up && { echo "port $PORT is busy"; exit 1; }
xvfb-run -a "$APP" >"$HOME_DIR/app.log" 2>&1 &
APP_PID=$!
for _ in $(seq 1 60); do up && break; sleep 1; done
up || { echo "FAIL: the daemon did not start with the app"; cat "$HOME_DIR/app.log"; exit 1; }
echo "ok: daemon is up while the app runs"
# 1. normal quit: SIGTERM to the app
kill -TERM "$(pgrep -x "$(basename "$APP")" | head -1)"
for _ in $(seq 1 20); do up || break; sleep 1; done
up && { echo "FAIL: daemon still up after the app was asked to quit"; exit 1; }
echo "ok: daemon stopped when the app quit"
wait "$APP_PID" 2>/dev/null || true
rm -rf "$HOME_DIR"
