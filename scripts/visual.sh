#!/bin/bash
# scripts/visual.sh TAG [app-binary] [frontend-dir] — screenshots of the chrome and of mashlib content (local pod folder,
# a public profile) in light and dark, in a separate app instance with its own data dir and ports.
# Read-only against remote pods. Stops only the app it started.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TAG="${1:?tag}"; APP="${2:-$ROOT/src-tauri/target-e2e/debug/data-kitchen}"; FRONT="${3:-}"
OUT="${OUT:-${TMPDIR:-/tmp}/data-kitchen-shots}"; mkdir -p "$OUT"
RUN="$(mktemp -d)"
freeport() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'; }
# A debug binary would load the dev URL (localhost:47390, which may be a window in use): always
# serve a frontend build (default: dist/) and point the E2E window at it. Release binaries embed theirs.
[ -z "$FRONT" ] && case "$APP" in *debug*) FRONT="$ROOT/dist";; esac
[ -n "$FRONT" ] && [ ! -f "$FRONT/index.html" ] && { echo "no frontend build at $FRONT (run pnpm build)" >&2; exit 2; }
EXTRA=()
if [ -n "$FRONT" ]; then
  FP=$(freeport); python3 -m http.server "$FP" --bind 127.0.0.1 --directory "$FRONT" > "$RUN/http.log" 2>&1 &
  HPID=$!; sleep 0.5; EXTRA=(DK_E2E_FRONTEND="http://localhost:$FP/")
fi
# Run a copy under a name of its own: WebKit's keychain key is per executable name, and macOS asks
# before another build reads an existing one (see scripts/e2e.sh). This run's key is deleted at exit.
RUN_NAME="dk-visual-$(date +%s)-$$"; case "$APP" in *debug*) RUN_NAME="$RUN_NAME-debug";; esac
mkdir -p "$RUN/bin"; cp "$APP" "$RUN/bin/$RUN_NAME"; cp "$(dirname "$APP")/sparq-lws-core" "$RUN/bin/" 2>/dev/null; APP="$RUN/bin/$RUN_NAME"
sed "s#{{TAG}}#$TAG#g" "$ROOT/e2e/visual/shots.json" > "$RUN/s.json"
# Test config: home on the embedded pod; nothing points at a real pod (scripts/e2e-config.py).
python3 "$ROOT/scripts/e2e-config.py" "$RUN/app"
env ${EXTRA[@]+"${EXTRA[@]}"} DK_DATA_DIR="$RUN/app" DK_PORT="$(freeport)" DK_POD_PORT="$(freeport)" DK_E2E="$RUN/s.json" DK_E2E_OUT="$RUN/result.json" DK_E2E_SHOTS="$OUT" \
  "$APP" > "$RUN/app.log" 2>&1 &
APID=$!
trap 'kill $APID 2>/dev/null; [ -n "${HPID:-}" ] && kill $HPID 2>/dev/null; security delete-generic-password -a "com.apple.WebKit.WebCrypto.master+$RUN_NAME" >/dev/null 2>&1' EXIT
wait $APID
python3 -c "
import json,sys
r=json.load(open('$RUN/result.json'))
for x in r.get('results',[]): print(('ok  ' if x['ok'] else 'FAIL'), x['do'], x.get('detail') or '')
print('PASS' if r.get('ok') else 'FAIL', r.get('error') or '')
"
echo "shots in $OUT, run dir $RUN"
