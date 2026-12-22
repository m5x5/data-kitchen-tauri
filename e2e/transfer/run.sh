#!/bin/bash
# e2e/transfer/run.sh <debug e2e binary> [scenario…]: copying, moving and syncing pods, with an independent
# checker (helper.mjs). Default: 80, 81 and 82. Removes this run's test logins from the Keychain at the end.
main() {
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="${1:?path of a debug binary built with --features e2e}"; shift
export OUT="${OUT:-$ROOT/e2e/out/transfer-$(date +%Y%m%d-%H%M%S)}"
SERVICE="dev.mpeters.datakitchen.logins.$(printf %s "$OUT/run/app" | shasum -a 256 | cut -c1-12)"
export DK_E2E_STAND_IN="$ROOT/e2e/transfer/helper.mjs"
export DK_E2E_WEB_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
[ $# -eq 0 ] && set -- 80-transfer 81-transfer-restart 82-transfer-interrupted
bash -c "$(cat "$ROOT/scripts/e2e.sh")" "$ROOT/scripts/e2e.sh" "$APP" "$@"
FAILED=$?
# A check that only succeeded at the second attempt is not hidden by a PASS.
echo "Checker: $(grep -cE '^(AGAIN|BROKEN OFF) ' "$OUT/stand-in.log") second attempts (AGAIN and BROKEN OFF in $OUT/stand-in.log)"
while security find-generic-password -s "$SERVICE" >/dev/null 2>&1; do security delete-generic-password -s "$SERVICE" >/dev/null 2>&1 || break; done
exit $FAILED
}
main "$@"
