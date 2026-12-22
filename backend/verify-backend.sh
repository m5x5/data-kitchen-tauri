#!/bin/bash
# verify-backend.sh — end-to-end check of the Data Kitchen backend pieces, all on loopback:
#   1. test IdP (CSS, https://localhost:<p1>/) in a temp dir, two seeded test users
#   2. embedded sparq pod (http://127.0.0.1:<p2>/me/) in a temp dir, owned by the test user's WebID,
#      trusting only the test IdP
#   3. verify-checks.mjs main: discovery, DCR, code+PKCE login, client credentials, anonymous/owner/
#      other-user/bad-token checks, GET/PUT/PATCH/POST/DELETE, mirror files, CORS
#   4. restart the pod, verify-checks.mjs after-restart: persistence from the plain files
#   5. restart on another port, verify-checks.mjs after-port-change: rebased IRIs, cleanup
# Everything started here is stopped by PID. Prints PASS/FAIL per check; exit status = failures.
# KEEP=1 keeps the temp dir.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/dk-verify.XXXXXX")"
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && for _ in $(seq 1 50); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; done
  if [ "${KEEP:-0}" = 1 ]; then echo "kept $TMP"; else rm -rf "$TMP"; fi
}
trap cleanup EXIT

free_port() { # a free loopback port outside the ranges other tools use (ephemeral range 49152+)
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}
wait_url() { # url timeout_s [curl args]
  local url="$1" t="$2"; shift 2
  local n=$((t * 20))
  for _ in $(seq 1 "$n"); do curl -sf -o /dev/null "$@" "$url" && return 0; sleep 0.05; done
  return 1
}
ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }

IDP_PORT=$(free_port); POD_PORT=$(free_port)
while [ "$POD_PORT" = "$IDP_PORT" ]; do POD_PORT=$(free_port); done
ISS="https://localhost:$IDP_PORT/"
"$HERE/make-test-tls.sh"
export NODE_EXTRA_CA_CERTS="$HERE/tls/ca.pem"
echo "temp dir $TMP · IdP $ISS · pod http://127.0.0.1:$POD_PORT/"

t0=$(ms)
"$HERE/start-test-idp.sh" "$TMP/idp" "$IDP_PORT" > "$TMP/idp.log" 2>&1 &
PIDS+=($!); disown $!
if wait_url "${ISS}.well-known/openid-configuration" 60 --cacert "$HERE/tls/ca.pem"; then
  echo "PASS idp: started  ($(( $(ms) - t0 )) ms)"
else
  echo "FAIL idp: did not start"; tail -30 "$TMP/idp.log"; exit 1
fi
WEBID=$(node -p "require('$TMP/idp/test-account.json').webId")

start_pod() {
  local t0; t0=$(ms)
  DK_EXTRA_CA_FILE="$HERE/tls/ca.pem" "$HERE/start-embedded-pod.sh" "$TMP/pod" "$POD_PORT" "$WEBID" "$ISS" me \
    >> "$TMP/pod.out" 2>> "$TMP/pod.log" &
  POD_PID=$!; PIDS+=($POD_PID); disown $POD_PID
  if wait_url "http://127.0.0.1:$POD_PORT/livez" 60; then
    POD_MS=$(( $(ms) - t0 ))
    return 0
  fi
  return 1
}
if start_pod; then
  echo "PASS pod: started and seeded  ($POD_MS ms to /livez, incl. seeding; RSS $(ps -o rss= -p $POD_PID | awk '{printf "%.1f MB", $1/1024}'))"
else
  echo "FAIL pod: did not start"; tail -30 "$TMP/pod.log"; exit 1
fi
if lsof -nP -a -p "$POD_PID" -iTCP -sTCP:LISTEN 2>/dev/null | grep -q "127.0.0.1:$POD_PORT"; then
  echo "PASS pod: listens on 127.0.0.1:$POD_PORT only"
else
  echo "FAIL pod: not bound to 127.0.0.1:$POD_PORT"; lsof -nP -a -p "$POD_PID" -iTCP -sTCP:LISTEN
fi

export DK_ISSUER="$ISS" DK_POD="http://127.0.0.1:$POD_PORT" DK_POD_NAME=me DK_ACCOUNT="$TMP/idp/test-account.json" \
  DK_DATADIR="$TMP/pod" DK_STATE="$TMP/state.json"
(cd "$HERE" && node verify-checks.mjs main); F1=$?
echo "     pod RSS after checks: $(ps -o rss= -p $POD_PID | awk '{printf "%.1f MB", $1/1024}')"

# Restart: stop by PID, start again from the same data dir.
kill "$POD_PID"; for _ in $(seq 1 50); do kill -0 "$POD_PID" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$POD_PID" 2>/dev/null; then echo "FAIL pod: did not stop on SIGTERM"; F1=$((F1+1)); fi
if start_pod; then echo "PASS pod: restarted  ($POD_MS ms to /livez)"; else echo "FAIL pod: restart"; tail -20 "$TMP/pod.log"; exit 1; fi
(cd "$HERE" && node verify-checks.mjs after-restart); F2=$?

# Port change: stop, start on a new port (rebase-pod.mjs rewrites the stored absolute IRIs).
kill "$POD_PID"; for _ in $(seq 1 50); do kill -0 "$POD_PID" 2>/dev/null || break; sleep 0.1; done
OLD_PORT=$POD_PORT; POD_PORT=$(free_port)
while [ "$POD_PORT" = "$IDP_PORT" ] || [ "$POD_PORT" = "$OLD_PORT" ]; do POD_PORT=$(free_port); done
if start_pod; then echo "PASS pod: restarted on new port $POD_PORT  ($POD_MS ms to /livez)"; else echo "FAIL pod: restart on new port"; tail -20 "$TMP/pod.log"; exit 1; fi
export DK_POD="http://127.0.0.1:$POD_PORT"
(cd "$HERE" && node verify-checks.mjs after-port-change); F2=$((F2 + $?))

if grep -q 'IMPORT-FAILED' "$TMP/pod.log"; then echo "FAIL pod: import errors"; grep 'IMPORT-FAILED' "$TMP/pod.log" | head; F2=$((F2+1)); else echo "PASS pod: no import errors in either boot"; fi
FAILS=$((F1 + F2))
echo "-----"
[ "$FAILS" = 0 ] && echo "ALL PASS" || echo "$FAILS FAILED (KEEP=1 to keep $TMP; logs: idp.log pod.log)"
exit "$FAILS"
