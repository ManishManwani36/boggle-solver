#!/usr/bin/env bash
# launch.sh — start the local HTTP server and open the boggle solver in the
# default browser. Stops the server on Ctrl-C.

set -euo pipefail

PORT="${PORT:-9876}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
URL="http://127.0.0.1:${PORT}/index.html"

# Pick the first python3 we can find.
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 not found in PATH" >&2
  exit 1
fi

# If something is already serving on that port, just open the URL.
if curl -sf -o /dev/null "${URL}"; then
  echo "Already running at ${URL} — opening browser."
  open "${URL}"
  exit 0
fi

echo "Serving ${HERE} on ${URL}"
echo "Ctrl-C to stop."

# Start server in background, open browser, wait.
# serve.py mirrors `python3 -m http.server` but sends `Cache-Control: no-store`
# for app files so an open tab never runs stale JS after an edit.
python3 "${HERE}/serve.py" "${PORT}" "${HERE}" &
SERVER_PID=$!

cleanup() {
  echo
  echo "Stopping server (pid ${SERVER_PID})…"
  kill "${SERVER_PID}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

sleep 0.5
open "${URL}"
wait "${SERVER_PID}"
