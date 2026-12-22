#!/bin/bash
# scripts/linux/smoke.sh <program> <out dir> — start the released app as a user would (no test mode): its window
# comes up, the pod answers, no second pod or window at a second start, and nothing is left after the end.
# Run it inside scripts/linux/desktop.sh.
set -uo pipefail
APP="$1"; OUT="$2"; mkdir -p "$OUT"
fail=0
check() { if [ "$2" = 0 ]; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
DATA="$XDG_DATA_HOME/dev.mpeters.datakitchen"
base() { cat "$DATA/pod/base-url" 2>/dev/null; }
wait_for() { for _ in $(seq "${T:-120}"); do "$@" >/dev/null 2>&1 && return 0; sleep 0.5; done; return 1; }
pod_up() { curl -sf "$(base)/livez"; }
pod_down() { ! curl -s -m 2 "$1/livez"; }
window() { xdotool search --onlyvisible --name '^Data Kitchen$'; }

"$APP" > "$OUT/app.log" 2>&1 & A=$!
wait_for curl -sf http://localhost:47391/; check "interface is served" $?
wait_for pod_up; check "embedded pod answers" $?
wait_for window; check "window is on screen" $?
sleep 8
import -window root "$OUT/start.png"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$(base)/me/public/")" = 200 ]; check "public folder can be read" $?
[ "$(curl -s -o /dev/null -w '%{http_code}' "$(base)/me/settings/prefs.ttl")" = 401 ]; check "private file needs a login" $?
W=$(window | head -1)
# Real key presses: the menu's Ctrl+L, an address, Enter.
xdotool windowactivate --sync "$W"; xdotool key ctrl+l; sleep 1; xdotool type --delay 40 './public/'; sleep 1; xdotool key Return; sleep 15
import -window root "$OUT/pod.png"
diff=$(compare -metric AE "$OUT/start.png" "$OUT/pod.png" null: 2>&1 | cut -d. -f1 | cut -d' ' -f1)
[ "${diff:-0}" -gt 20000 ]; check "Ctrl+L and an address show another page ($diff pixels changed)" $?

if [ "${KEYRING:-yes}" = none ]; then
  grep -rq 'logins cannot be remembered' "$DATA/logs"; check "no keyring: the log says so in a plain sentence" $?
  kill -0 $A 2>/dev/null; check "no keyring: the app keeps running" $?
fi

PODS=$(pgrep -fc 'sparq-lws-core' || true)
timeout 30 "$APP" > "$OUT/second.log" 2>&1; code=$?
[ $code = 0 ] && kill -0 $A 2>/dev/null; check "a second start ends and leaves the first alone (exit $code)" $?
[ "$(pgrep -fc 'sparq-lws-core')" = "$PODS" ]; check "still one pod" $?

B=$(base)
xdotool windowactivate --sync "$(window | head -1)"; xdotool key ctrl+q
T=40 wait_for bash -c "! kill -0 $A"; check "Ctrl+Q ends the app" $?
T=20 wait_for pod_down "$B"; check "the pod ends with it" $?

"$APP" > "$OUT/again.log" 2>&1 & A=$!
wait_for pod_up; check "starts again" $?
[ "$(base)" = "$B" ]; check "same pod address" $?
APPPID=$(pgrep -x data-kitchen | head -1)
kill -9 "$APPPID"; T=24 wait_for pod_down "$B"; check "the pod ends when the app is killed" $?
pkill -9 -f sparq-lws-core; kill $A 2>/dev/null
[ $fail = 0 ] && echo "SMOKE PASS" || { echo "SMOKE FAIL"; for f in "$OUT"/*.log; do echo "== $f"; tail -n 30 "$f"; done; }
exit $fail
