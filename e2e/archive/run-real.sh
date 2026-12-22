#!/bin/bash
# e2e/archive/run-real.sh <Pod Archive Test.app> [e2e binary]: Data Kitchen (test build) with a real Pod
# Archive (test build). Ends with the automatic part. With HAND=1 somebody drags between the two windows
# instead; what to do and the result of each direction appear here (HAND_SECONDS each, default 300).
# HAND=rehearse does the same with simulated drags (rehearse-1: the first only). Both windows come to the front once, at the start;
# not in a rehearsal or with HAND_QUIET=1.
#
# The user's own Pod Archive on 47800 is never asked, started or stopped, and run.sh fails if this run
# tried to reach it. With WRONG_KEY=1 Data Kitchen gets another key, and must send nothing.
# With COPIES=1 files really go there and back; a script takes the place of the drop on Pod Archive.
# The test archive gets a new folder; only the process started here is stopped.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="${1:?path of Pod Archive Test.app}"; shift
[[ "$APP" == /* && "$(basename "$APP")" == "Pod Archive Test.app" && -d "$APP/Contents/MacOS" ]] || { echo "not an absolute path of Pod Archive Test.app: $APP" >&2; exit 2; }
ARCHIVE=47810 PAGE=47812 OURS=47391 # OURS: an address Pod Archive accepts requests from
free() { ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
for p in $ARCHIVE $PAGE $OURS; do free $p || { echo "port $p is in use" >&2; exit 2; }; done

# Every run of this app shares one web storage: a login from another run would still be there. Checked here
# before anything opens, by the page before the first drag, and all the time while somebody may drag.
# LOGIN_STORAGE: one more folder to check, for the test of this very check; the real one is always checked.
export DK_LOGIN_STORAGE="$HOME/Library/WebKit/dev.mpeters.pod-archive-test${LOGIN_STORAGE:+:$LOGIN_STORAGE}"
IFS=: read -r -a STORES <<< "$DK_LOGIN_STORAGE"
if ! WHY="$(node "$ROOT/e2e/archive/login-check.mjs" "${STORES[@]}" 2>&1)"; then
  echo "STOP  $WHY" >&2
  echo "      Nothing was opened, offered or dropped. Log out in Pod Archive Test first, then start again." >&2
  exit 4
fi

export OUT="${OUT:-$ROOT/e2e/out/archive-real-$(date +%H%M%S)}"
mkdir -p "$OUT"
FOLDER="$(cd "$(mktemp -d "$OUT/pod-archive-XXXXXX")" && pwd -P)"
# The one process that runs this very app with this very folder; empty if there is none.
mine() { ps -axww -o pid=,command= | APP="$APP/Contents/MacOS/" F="--test-folder $FOLDER " awk 'index($0, ENVIRON["F"]) && index($0, ENVIRON["APP"]) { print $1 }'; }
stop() {
  local pid; pid="$(mine)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  kill "$pid" 2>/dev/null
  for _ in $(seq 1 50); do [ "$(mine)" = "$pid" ] || return 0; sleep 0.2; done
  echo "Pod Archive Test (pid $pid) did not stop" >&2
}
trap stop EXIT
# In the background: it must not take the keyboard from somebody who is typing. HAND=1 brings it forward later.
open -n -g "$APP" --args --test-folder "$FOLDER" --archive-port $ARCHIVE --page-port $PAGE --test-calls || exit 1

PID=""
for _ in $(seq 1 150); do
  PID="$(mine)"
  if [[ "$PID" =~ ^[0-9]+$ ]] && [ -f "$FOLDER/link-key" ] && lsof -nP -a -p "$PID" -iTCP:$ARCHIVE -sTCP:LISTEN >/dev/null 2>&1; then break; fi
  PID=""; sleep 0.2
done
[ -n "$PID" ] || { echo "Pod Archive Test did not start: no key or not listening on $ARCHIVE" >&2; ls -la "$FOLDER" >&2; exit 1; }
[ "$(stat -f '%Lp %z' "$FOLDER/link-key")" = "600 64" ] || { echo "link-key has other rights or another length" >&2; exit 1; }
echo "Pod Archive Test: pid $PID, port $ARCHIVE, folder $FOLDER"

# Data Kitchen gets a copy of the key, which a check may replace by a wrong one.
export DK_REAL_PORT=$ARCHIVE DK_REAL_FOLDER="$FOLDER" DK_REAL_KEY_COPY="$OUT/our-key"
(umask 077; cat "$FOLDER/link-key" > "$DK_REAL_KEY_COPY")
export REAL_PORT=$ARCHIVE REAL_KEY="$DK_REAL_KEY_COPY" E2E_FRONT_PORT=$OURS SCENARIO=61-archive-real
if [ -n "${COPIES:-}" ]; then
  [ "$(stat -f '%Lp %z' "$FOLDER/test-key" 2>/dev/null)" = "600 64" ] || { echo "this build of Pod Archive Test has no test calls" >&2; exit 1; }
  export SCENARIO=64-archive-real-copies
fi
if [ -n "${WRONG_KEY:-}" ]; then
  export SCENARIO=63-archive-real-wrong-key REAL_KEY="$OUT/wrong-key"
  (umask 077; openssl rand -hex 32 | tr -d '\n' > "$REAL_KEY")
fi
if [ -n "${HAND:-}" ]; then
  export HAND SCENARIO=62-archive-real-by-hand DK_HAND_LOG="$OUT/hand.txt" DK_PLACE="0 33 652 916" DK_PID_FILE="$OUT/data-kitchen.pid"
  TOP=front; [ -n "${HAND_QUIET:-}" ] && TOP=
  if [[ "$HAND" == rehearse* ]]; then TOP=; else export DK_REAL_DRAGS=1; fi
  : > "$DK_HAND_LOG"
  clang -fobjc-arc -framework ApplicationServices -framework Foundation -o "$OUT/place" "$ROOT/e2e/archive/place.m" || exit 1
  echo "Starting Data Kitchen. This takes a few seconds."
  "$ROOT/e2e/archive/run.sh" "$@" > "$OUT/log.txt" 2>&1 & RUN=$!
  trap '[ -z "$RUN" ] || { kill $RUN; wait $RUN; } 2>/dev/null; stop' EXIT
  trap 'exit 130' INT TERM
  SHOWN=0
  show() {
    local line n=0
    while IFS= read -r line; do
      n=$((n + 1)); [ $n -gt $SHOWN ] || continue
      SHOWN=$n
      if [ "$line" = READY ]; then
        sleep 1
        "$OUT/place" "$PID" 652 33 860 916 $TOP || echo "Please move the window Pod Archive Test next to Data Kitchen."
        [ -n "$TOP" ] && "$OUT/place" "$(cat "$DK_PID_FILE")" 0 33 652 916 $TOP
      else echo "$line"; fi
    done < "$DK_HAND_LOG"
  }
  while kill -0 $RUN 2>/dev/null; do show; sleep 0.3; done
  wait $RUN; RC=$?; RUN=
  show
  PASSED=$(grep -c '^PASS' "$DK_HAND_LOG")
  [ "$PASSED" = 2 ] || grep -q -E '^(FAIL|STOP)' "$DK_HAND_LOG" || echo "FAIL  Data Kitchen ended early."
  [ $PASSED = 1 ] && ! grep -q -E '^(FAIL|STOP)' "$DK_HAND_LOG" && echo "FAIL  Pod Archive to Data Kitchen: this drag was missing."
  if grep -q "^STOP" "$DK_HAND_LOG"; then echo "Stopped. Nothing more was offered or dropped."; exit 4; fi
  if [ $PASSED = 2 ] && [ $RC = 0 ]; then echo "Both directions work."; else echo "Not finished: $PASSED of 2 directions passed. Details: $OUT/log.txt"; RC=1; fi
  exit $RC
fi
"$ROOT/e2e/archive/run.sh" "$@"
