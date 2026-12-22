#!/bin/bash
# scripts/e2e-web.sh <debug e2e binary> [native|child] — web tabs are kept away from the app, this Mac and
# the local network (38-web-isolation), and outside content inside the main window (39-frames).
#   native: the plain WKWebView of the Mac app          cargo build --features e2e
#   child:  Tauri child webviews (Window::add_child)    cargo build --features e2e,web-child
# Only invented pages on this Mac; no real site is contacted.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:?path of a debug binary built with --features e2e}"
export DK_WEB_BACKEND="${2:-native}"
if [ "$DK_WEB_BACKEND" = child ] && ! strings -a "$APP" | grep -F web-page- >/dev/null; then echo "this binary has no child webviews; build with --features e2e,web-child" >&2; exit 2; fi
export OUT="${OUT:-$ROOT/e2e/out/web-$DK_WEB_BACKEND-$(date +%Y%m%d-%H%M%S)}"
export DK_E2E_WEB_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
export DK_E2E_WEB_PUBLIC="http://localhost:$DK_E2E_WEB_PORT"
export DK_E2E_STAND_IN="$ROOT/e2e/tools/web-isolation.mjs"
exec "$ROOT/scripts/e2e.sh" "$APP" 38-web-isolation 39-frames
