#!/bin/bash
# scripts/check-release.sh [binary] — the shipped app must not contain the E2E test mode:
# DK_E2E is never read, no frontend-URL override, no child webview switch.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${1:-$ROOT/src-tauri/target/release/bundle/macos/Data Kitchen.app/Contents/MacOS/data-kitchen}"
[ -f "$BIN" ] || { echo "no binary at $BIN"; exit 2; }
fail=0
# Not grep -q: it stops reading at the first hit, `strings` then dies of SIGPIPE, and pipefail turns the hit into "absent".
# Only names that exist solely with the features `e2e` and `web-child`. Others (DK_E2E_IDP, DK_POD_EXTRA_CA, …)
# are in every build, in commands that refuse to work because DK_E2E itself is never read ("DK_E2E: " is its error text).
for s in "DK_E2E: " DK_E2E_OUT DK_E2E_FRONTEND DK_E2E_ARCHIVE_KEY DK_E2E_ARCHIVE_PORT DK_E2E_PICK_APP DK_E2E_WEB_PUBLIC DK_WEB_BACKEND; do
  if strings -a "$BIN" | grep -F "$s" >/dev/null; then echo "FAIL: '$s' found in $BIN"; fail=1; else echo "ok   '$s' absent"; fi
done
[ $fail -eq 0 ] && echo PASS || echo FAIL
exit $fail
