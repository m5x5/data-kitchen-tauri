#!/bin/bash
# e2e/archive/run.sh [test binary]: archive drag and drop in the real window, against the stand-in on
# a free port. The user's own Pod Archive may be running on 47800: the app cannot reach that port in
# this run (dragsim.m), and the run fails if anything in it tried.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${1:-$ROOT/src-tauri/target-e2e/debug/data-kitchen}"
TMP="$(mktemp -d)"
clang -dynamiclib -fobjc-arc -Wno-deprecated-declarations -framework AppKit -framework WebKit -o "$TMP/dragsim.dylib" "$ROOT/e2e/archive/dragsim.m" || exit 1
export OUT="${OUT:-$ROOT/e2e/out/archive-$(date +%H%M%S)}"
export DK_SNAP_DIR="$OUT/shots"
mkdir -p "$DK_SNAP_DIR" "$OUT/run"
# The key of the test archive (made by the stand-in) and what is dragged in "from Finder".
export DK_E2E_ARCHIVE_KEY="$OUT/run/link-key" DK_DROP_FILE="$TMP/from finder.txt" DK_DROP_FOLDER="$TMP/a folder" DK_DROP_IMAGE="$TMP/face.png"
rm -f "$DK_E2E_ARCHIVE_KEY"
echo iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg== | base64 -D > "$DK_DROP_IMAGE"
printf 'from Finder' > "$DK_DROP_FILE"; mkdir -p "$DK_DROP_FOLDER"; printf x > "$DK_DROP_FOLDER/x.txt"
node "$ROOT/e2e/archive/stand-in.mjs" > "$TMP/stand-in.log" 2>&1 & SID=$!
# The test login is remembered in the Keychain under a name made from the test data folder.
KEYS="dev.mpeters.datakitchen.logins.$(printf %s "$OUT/run/app" | shasum -a 256 | cut -c1-12)"
cleanup() {
  kill $SID 2>/dev/null
  rm -rf "$TMP"
  while security delete-generic-password -s "$KEYS" >/dev/null 2>&1; do :; done
}
trap cleanup EXIT
sleep 1; kill -0 $SID 2>/dev/null || { cat "$TMP/stand-in.log"; exit 1; }
read -r DK_E2E_ARCHIVE_PORT DK_CANARY_PORT < "$TMP/stand-in.log"
[[ "$DK_E2E_ARCHIVE_PORT" =~ ^[0-9]+$ && "$DK_CANARY_PORT" =~ ^[0-9]+$ && "$DK_E2E_ARCHIVE_PORT" != 47800 ]] || { echo "no port from the stand-in" >&2; exit 1; }
export DK_E2E_ARCHIVE_PORT DK_CANARY_PORT DK_FORBIDDEN_LOG="$OUT/run/forbidden.log"
rm -f "$DK_FORBIDDEN_LOG"; touch "$DK_FORBIDDEN_LOG"
SCEN="${SCENARIO:-60-archive}"
if [ -n "${REAL_PORT:-}" ]; then
  # From run-real.sh: the app talks to a real Pod Archive; the stand-in only serves the checks and the canary.
  [[ "$REAL_PORT" =~ ^[0-9]+$ && "$REAL_PORT" != 47800 && -f "${REAL_KEY:-}" ]] || { echo "REAL_PORT or REAL_KEY is not usable" >&2; exit 1; }
  sed "s|{{CHECKS}}|http://127.0.0.1:$DK_E2E_ARCHIVE_PORT|g" "$ROOT/e2e/manual/$SCEN.json" > "$TMP/$SCEN.json"
  SCEN="$TMP/$SCEN.json"
  export DK_E2E_ARCHIVE_PORT="$REAL_PORT" DK_E2E_ARCHIVE_KEY="$REAL_KEY"
fi
# scripts/e2e.sh recognises debug builds by their path.
APP="$TMP/debug-app.sh"; [[ "$BIN" == *debug* ]] || APP="$TMP/app.sh"
printf '#!/bin/bash\nexport DYLD_INSERT_LIBRARIES=%q\nexec %q "$@"\n' "$TMP/dragsim.dylib" "$(cd "$(dirname "$BIN")" && pwd)/data-kitchen" > "$APP"; chmod +x "$APP"
"$ROOT/scripts/e2e.sh" "$APP" "$SCEN"
RC=$?
# Nothing may have tried 47800, and the attempts on the canary must have been noticed.
if grep -q "^47800 " "$DK_FORBIDDEN_LOG"; then echo "FAIL: this run tried to reach port 47800:"; sort "$DK_FORBIDDEN_LOG" | uniq -c; RC=1; fi
if [ "${SCENARIO:-60-archive}" = 60-archive ] || [ -n "${REAL_PORT:-}" ]; then
  grep -q "^$DK_CANARY_PORT page$" "$DK_FORBIDDEN_LOG" || { echo "FAIL: attempts by the page are not noticed"; RC=1; }
  grep -q " watched$" "$DK_FORBIDDEN_LOG" || { echo "FAIL: connections of the native side are not watched"; RC=1; }
fi
[ $RC = 0 ] && echo "port 47800: no attempt"
exit $RC
