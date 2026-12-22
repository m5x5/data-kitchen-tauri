#!/bin/bash
# scripts/e2e.sh — end-to-end tests in the real app (its own WKWebView), against a local TEST IdP.
#
#   scripts/e2e.sh [app-binary] [scenario …]
#
# app-binary  default: src-tauri/target/release/bundle/macos/Data Kitchen.app/Contents/MacOS/data-kitchen
# scenarios   default: all of e2e/scenarios/*.json in order (names without .json)
#
# Starts the test IdP (Community Solid Server over HTTPS with a test-only CA, fresh accounts) on a
# free port, then runs every scenario as a separate app launch sharing one test data dir (so the
# later scenarios see what the earlier ones persisted: bookmarks, session, tabs). Each launch gets
# DK_E2E=<scenario>, writes <out>/<name>.result.json and exits. Also checks that the pod sidecar
# does not outlive an app killed with SIGKILL. Stops only the PIDs it started. Prints PASS/FAIL.
# Order: 71-dashboard tests a fresh install; run it in its own call (50-plugins sets a weather place).
#
# Env: OUT (results + screenshots dir), DK_BACKEND (dir with start-test-idp.sh, test-idp/node_modules, tls/)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-$ROOT/src-tauri/target/release/bundle/macos/Data Kitchen.app/Contents/MacOS/data-kitchen}"
shift || true
SCEN=("$@")
[ ${#SCEN[@]} -eq 0 ] && SCEN=($(ls "$ROOT/e2e/scenarios/" | sed -n 's/\.json$//p' | sort))
OUT="${OUT:-$ROOT/e2e/out/$(date +%Y%m%d-%H%M%S)}"
BACKEND="${DK_BACKEND:-$ROOT/backend}"
[ -d "$BACKEND/test-idp/node_modules" ] || (cd "$BACKEND/test-idp" && npm ci)
"$BACKEND/make-test-tls.sh"
mkdir -p "$OUT"; chmod 700 "$OUT"
RUN="$OUT/run"; mkdir -p "$RUN"
[ -x "$APP" ] || { echo "no app binary at $APP" >&2; exit 2; }
# A debug binary would load the dev URL (localhost:47390, perhaps a window in use): serve a frontend build
# instead (FRONT=<dist dir>, default dist/) on a fixed port for the whole run (same origin = same
# session storage across scenarios).
FRONT_PORT=""
case "$APP" in *debug*) FRONT="${FRONT:-$ROOT/dist}"; [ -f "$FRONT/index.html" ] || { echo "no frontend build at $FRONT" >&2; exit 2; };; *) FRONT="";; esac

# WebKit encrypts stored CryptoKeys (the DPoP key of a login) with a master key kept in the login
# Keychain per executable name; macOS asks before another build (ad-hoc signed: "another program")
# may read an existing one, and the login hangs until someone answers. Run a copy under a name of
# its own, so it creates its own key without a prompt, and delete that key at the end.
RUN_NAME="dk-e2e-$(date +%s)-$$"
case "$APP" in *debug*) RUN_NAME="$RUN_NAME-debug";; esac
RUN_BIN_DIR="$(mktemp -d)/bin"; mkdir -p "$RUN_BIN_DIR"
cp "$APP" "$RUN_BIN_DIR/$RUN_NAME"; cp "$(dirname "$APP")/sparq-lws-core" "$RUN_BIN_DIR/" 2>/dev/null
ORIG_APP="$APP"; APP="$RUN_BIN_DIR/$RUN_NAME"

freeport() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'; }
IDP_PORT=$(freeport); APP_PORT=$(freeport); POD_PORT=$(freeport)
PIDS=()
cleanup() {
  for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; sleep 0.5; for p in ${PIDS[@]+"${PIDS[@]}"}; do kill -9 "$p" 2>/dev/null; done
  # Only this run's own WebKit key (see RUN_NAME); never the app's or another build's.
  security delete-generic-password -a "com.apple.WebKit.WebCrypto.master+$RUN_NAME" >/dev/null 2>&1
  rm -rf "$(dirname "$RUN_BIN_DIR")"
}
trap cleanup EXIT

echo "== test IdP on https://localhost:$IDP_PORT/ (backend $BACKEND)"
# The CA lets the server read its own WebIDs; without it, it refuses logins on its own pods.
NODE_EXTRA_CA_CERTS="$BACKEND/tls/ca.pem" "$BACKEND/start-test-idp.sh" "$RUN/idp" "$IDP_PORT" > "$OUT/idp.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 120); do
  curl -sf --cacert "$BACKEND/tls/ca.pem" "https://localhost:$IDP_PORT/.well-known/openid-configuration" >/dev/null && break
  sleep 0.5
done
curl -sf --cacert "$BACKEND/tls/ca.pem" "https://localhost:$IDP_PORT/.well-known/openid-configuration" >/dev/null || { echo "test IdP did not start; see $OUT/idp.log"; exit 1; }
# Credentials stay in files with mode 600; never printed.
python3 - "$RUN/idp/test-account.json" "$RUN/idp.json" "https://localhost:$IDP_PORT/" "$BACKEND/tls/ca.pem" <<'PY'
import json, os, sys
a = json.load(open(sys.argv[1]))
fd = os.open(sys.argv[2], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, json.dumps({"issuer": sys.argv[3], "caFile": sys.argv[4], "email": a["email"], "password": a["password"]}).encode())
os.close(fd)
open(os.path.dirname(sys.argv[2]) + "/webids.env", "w").write(f'TEST_WEBID={a["webId"]}\nOTHER_WEBID={a["other"]["webId"]}\n')
PY
source "$RUN/webids.env"

if [ -n "$FRONT" ]; then
  FRONT_PORT="${E2E_FRONT_PORT:-$(freeport)}" # E2E_FRONT_PORT: when the page needs a certain address
  python3 -m http.server "$FRONT_PORT" --bind 127.0.0.1 --directory "$FRONT" > "$OUT/frontend.log" 2>&1 &
  PIDS+=($!)
  export DK_E2E_FRONTEND="http://localhost:$FRONT_PORT/"
fi
APP_ORIGIN="http://localhost:${FRONT_PORT:-$APP_PORT}"
export DK_DATA_DIR="$RUN/app" DK_PORT="$APP_PORT" DK_POD_PORT="$POD_PORT" DK_POD_OWNER="$TEST_WEBID" \
  DK_POD_ISSUERS="https://localhost:$IDP_PORT/" DK_POD_EXTRA_CA="$BACKEND/tls/ca.pem" DK_E2E_IDP="$RUN/idp.json" \
  DK_E2E_APP_ORIGIN="$APP_ORIGIN" DK_E2E_SHOTS="$OUT/shots" DK_E2E_MUSIC_FOLDER="$ROOT/e2e/fixtures/music"
mkdir -p "$DK_DATA_DIR" "$OUT/shots"
# Test config: home on the embedded pod, only the test provider; nothing points at a real pod.
python3 "$ROOT/scripts/e2e-config.py" "$DK_DATA_DIR" "https://localhost:$IDP_PORT/" "$TEST_WEBID"
# Extra local servers of a scenario group (scripts/e2e-tools.sh): <script> <port> <app origin> <pod url>.
if [ -n "${DK_E2E_STAND_IN:-}" ]; then node "$DK_E2E_STAND_IN" "$DK_E2E_WEB_PORT" "$APP_ORIGIN" "http://127.0.0.1:$POD_PORT/me/" > "$OUT/stand-in.log" 2>&1 & PIDS+=($!); fi
# File manager (20-files): what the native dialogs "pick" in E2E mode.
export DK_E2E_FILES="$RUN/files"
mkdir -p "$DK_E2E_FILES/load/sub" "$DK_E2E_FILES/save"
printf 'hello from the Mac' > "$DK_E2E_FILES/load/hello.txt"
python3 -c 'import sys; open(sys.argv[1], "wb").write(bytes(range(256)))' "$DK_E2E_FILES/load/sub/pic ü.png"
# Names as macOS apps create them (decomposed umlauts), spaces, URL characters, an empty folder.
python3 - "$DK_E2E_FILES/load" <<'PY'
import os, sys, unicodedata
base = sys.argv[1]
def put(path, text):
    f = os.path.join(base, unicodedata.normalize("NFD", path)); os.makedirs(os.path.dirname(f), exist_ok=True)
    open(f, "w").write(text)
deep = "Fotos & Größe/Übung 1 #2/"
put(deep + "Notiz ß.md", "# Größe"); put(deep + "seite.html", "<p>hi</p>"); put(deep + "100% sicher?.txt", "ja")
put(deep + "daten.ttl", '<#a> <http://purl.org/dc/terms/title> "Übung".'); put(deep + "LICENSE", "MIT")
put(deep + "x.jsonld", '{"@id": "#a", "http://purl.org/dc/terms/title": "json"}')
os.makedirs(os.path.join(base, "leer"), exist_ok=True)
PY

TOTAL=0; FAILED=0
for s in "${SCEN[@]}"; do
  # A scenario is a name in e2e/scenarios/ or a path to a .json file.
  if [ -f "$s" ]; then src="$s"; s="$(basename "$s" .json)"; else src="$ROOT/e2e/scenarios/$s.json"; fi
  [ -f "$src" ] || { echo "no scenario $s"; FAILED=$((FAILED+1)); continue; }
  # Placeholders: {{TEST_WEBID}} {{OTHER_WEBID}} {{IDP}} {{POD}} {{APP}} {{ARCHIVE}}
  # (WebIDs contain "#", so "|" delimits the sed expressions.)
  sed -e "s|{{TEST_WEBID}}|$TEST_WEBID|g" -e "s|{{OTHER_WEBID}}|$OTHER_WEBID|g" -e "s|{{IDP}}|https://localhost:$IDP_PORT/|g" \
      -e "s|{{POD}}|http://127.0.0.1:$POD_PORT/me/|g" -e "s|{{APP}}|$APP_ORIGIN|g" \
      -e "s|{{ARCHIVE}}|http://127.0.0.1:${DK_E2E_ARCHIVE_PORT:-9}|g" \
      -e "s|{{PODENC}}|http%3A%2F%2F127.0.0.1%3A$POD_PORT%2Fme%2F|g" -e "s|{{WEB}}|http://localhost:${DK_E2E_WEB_PORT:-9}|g" -e "s|{{WEBENC}}|http%3A%2F%2Flocalhost%3A${DK_E2E_WEB_PORT:-9}|g" "$src" > "$RUN/$s.json"
  [ "$(uname)" = Linux ] && python3 "$ROOT/scripts/linux/scenario.py" "$RUN/$s.json"
  python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$RUN/$s.json" || { echo "   FAIL: scenario $s is not valid JSON after substitution"; FAILED=$((FAILED+1)); TOTAL=$((TOTAL+1)); continue; }
  res="$OUT/$s.result.json"; rm -f "$res"
  # E2E_RESIGN_BEFORE=<scenario>: re-sign this run's copy (ad hoc, new identifier) before that
  # scenario, like an update of the app: same name and path, a different program to macOS.
  if [ "${E2E_RESIGN_BEFORE:-}" = "$s" ]; then
    codesign -f -s - -i "dk.e2e.resigned.$RUN_NAME" "$APP" 2>&1 | sed 's/^/   /'
    echo "   re-signed $(basename "$APP"): cdhash $(codesign -dvvv "$APP" 2>&1 | sed -n 's/^CDHash=//p')"
  fi
  echo "== scenario $s"
  if [ "$s" = "zz-orphan" ]; then
    # Kill -9 the app; its pod must go away by itself (watchdog).
    DK_E2E="$RUN/$s.json" DK_E2E_OUT="$res" "$APP" > "$OUT/$s.app.log" 2>&1 &
    apid=$!; PIDS+=($apid)
    for i in $(seq 1 100); do [ -f "$DK_DATA_DIR/pod/sparq.pid" ] && curl -sf "http://127.0.0.1:$POD_PORT/livez" >/dev/null && break; sleep 0.2; done
    spid=$(cat "$DK_DATA_DIR/pod/sparq.pid" 2>/dev/null)
    kill -9 $apid; sleep 7
    if [ -n "$spid" ] && ! kill -0 "$spid" 2>/dev/null; then ok=true; detail="pod pid $spid gone after app SIGKILL"; else ok=false; detail="pod pid ${spid:-?} still alive after app SIGKILL"; kill "$spid" 2>/dev/null; fi
    printf '{"scenario":"zz-orphan","ok":%s,"detail":"%s"}\n' "$ok" "$detail" > "$res"
  else
    DK_E2E="$RUN/$s.json" DK_E2E_OUT="$res" "$APP" > "$OUT/$s.app.log" 2>&1 &
    apid=$!; PIDS+=($apid)
    # E2E_SAMPLE_AFTER=<s>: record the app's thread stacks once after that many seconds (to see
    # where a hang sits, e.g. which thread waits for the Keychain).
    if [ -n "${E2E_SAMPLE_AFTER:-}" ]; then
      ( sleep "$E2E_SAMPLE_AFTER"; kill -0 $apid 2>/dev/null && sample $apid 3 -file "$OUT/$s.sample.txt" >/dev/null 2>&1 ) &
    fi
    wait $apid
    echo "   exit $?"
    # The pod sidecar must be gone after a normal exit.
    spid=$(cat "$DK_DATA_DIR/pod/sparq.pid" 2>/dev/null); [ -n "$spid" ] && kill -0 "$spid" 2>/dev/null && echo "   WARNING: pod pid $spid survived the app"
  fi
  TOTAL=$((TOTAL+1))
  python3 - "$res" <<'PY' || FAILED=$((FAILED+1))
import json, sys
try:
    r = json.load(open(sys.argv[1]))
except Exception as e:
    print(f"   FAIL: no result ({e})"); sys.exit(1)
for x in r.get("results", []):
    mark = "ok  " if x["ok"] else "FAIL"
    print(f"   {mark} {x['step']:>2} {x['do']:<15} {x.get('ms',0):>6} ms  {(x.get('note') or '')[:60]:<60} {str(x.get('detail') or '')[:110]}")
if "detail" in r and "results" not in r: print("   " + r["detail"])
if r.get("error"): print("   ERROR: " + r["error"])
print(f"   => {'PASS' if r.get('ok') else 'FAIL'}" + (f" ({r.get('passed')}/{r.get('total')} steps, {r.get('ms',0)/1000:.1f}s)" if 'total' in r else ""))
sys.exit(0 if r.get("ok") else 1)
PY
done
# On Linux nothing would encrypt a login key in the web view's storage, so none may get there.
if [ "$(uname)" = Linux ]; then
  TOTAL=$((TOTAL+1)); dbs=$(find "$DK_DATA_DIR/webview" -type f | wc -l)
  bad=$(find "$DK_DATA_DIR/webview" -type f -ipath '*indexeddb*' -exec grep -laiE 'soidc|refresh_?token|dpop' {} + | wc -l)
  if [ "$dbs" -gt 0 ] && [ "$bad" -eq 0 ]; then echo "== no stored page login on disk: ok ($dbs files of web storage)"; else echo "== FAIL: page login on disk ($bad of $dbs files)"; FAILED=$((FAILED+1)); fi
fi
# No log may hold a test password or a token (prints only where, never what).
python3 - "$DK_DATA_DIR/logs" "$RUN/idp/test-account.json" <<'PY' || { FAILED=$((FAILED+1)); TOTAL=$((TOTAL+1)); }
import json, pathlib, re, sys
def passwords(x):
    if isinstance(x, dict):
        for k, v in x.items():
            if k == "password" and isinstance(v, str): yield v
            else: yield from passwords(v)
secrets = list(passwords(json.load(open(sys.argv[2]))))
assert secrets, "no test passwords to look for"
logs = [f for f in pathlib.Path(sys.argv[1]).glob("*.log*") if f.is_file()]
bad = [f"{f.name}:{n}" for f in logs for n, l in enumerate(f.read_text(errors="replace").splitlines(), 1)
       if any(s in l for s in secrets) or re.search(r"eyJ[\w-]{8,}\.[\w-]+|(?i:authorization: *(bearer|dpop|basic) +(?!\[)\S)", l)]
print(f"== logs without secrets: {'FAIL ' + ', '.join(bad[:10]) if bad else 'ok'} ({', '.join(sorted(f.name for f in logs)) or 'no logs'})")
sys.exit(1 if bad or not logs else 0)
PY

echo
echo "E2E: $((TOTAL-FAILED))/$TOTAL scenarios passed. Results and screenshots: $OUT"
[ $FAILED -eq 0 ] && echo PASS || echo FAIL
exit $FAILED
