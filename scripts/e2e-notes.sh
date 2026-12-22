#!/bin/bash
# scripts/e2e-notes.sh <binary built with --features e2e> — notes on the app's window, with a stand-in for the pod
# inbox bridge on a free port (../annotate-widget/test/fake-bridge.ts). Nothing reaches the real bridge.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export DK_E2E_WEB_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
export DK_E2E_STAND_IN="$ROOT/../annotate-widget/test/fake-bridge.ts"
exec "$ROOT/scripts/e2e.sh" "${1:?path of a binary built with --features e2e}" 92-notes
