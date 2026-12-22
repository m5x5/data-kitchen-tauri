#!/bin/bash
# scripts/check-release.sh [binary] — the shipped app must not contain the E2E test mode:
# DK_E2E is never read, no frontend-URL override, no child webview switch.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${1:-$ROOT/src-tauri/target/release/bundle/macos/Data Kitchen.app/Contents/MacOS/data-kitchen}"
[ -f "$BIN" ] || { echo "no binary at $BIN"; exit 2; }
fail=0
# Not grep -q: it stops reading at the first hit, `strings` then dies of SIGPIPE, and pipefail turns the hit into "absent".
# Names that exist solely with the features `e2e` (DK_E2E and all DK_E2E_…, the test pod settings) and `web-child`.
for s in DK_E2E DK_POD_EXTRA_CA DK_POD_OWNER DK_WEB_BACKEND; do
  if strings -a "$BIN" | grep -F "$s" >/dev/null; then echo "FAIL: '$s' found in $BIN"; fail=1; else echo "ok   '$s' absent"; fi
done
[ $fail -eq 0 ] && echo PASS || echo FAIL
exit $fail
