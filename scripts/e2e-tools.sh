#!/bin/bash
# scripts/e2e-tools.sh <debug e2e binary> [scenario …] — the tool features in the real app: context menu, SPARQL
# queries, web pages in a tab (with a hostile page), appearance across a restart, external editors
# (a small test app made here), live graphs, settings as RDF, and bin/dk-curl against the running pod.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:?path of a debug binary built with --features e2e}"; shift
export OUT="${OUT:-$ROOT/e2e/out/tools-$(date +%Y%m%d-%H%M%S)}"
SCEN=("$@"); [ ${#SCEN[@]} -eq 0 ] && SCEN=(30-context-menu 31-query 32-web-page 33-appearance 34-appearance-restart 35-editors 36-graph 37-settings-rdf)
mkdir -p "$OUT/run"
export DK_E2E_WEB_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
export DK_E2E_STAND_IN="$ROOT/e2e/tools/stand-in.mjs"

# An "editor" that adds a line to each file it is asked to open, as a real app gets it from macOS.
if [ "$(uname)" = Linux ]; then
export DK_E2E_PICK_APP="$OUT/run/DkTestEditor.desktop"
printf '#!/bin/bash\nfor p in "$@"; do n=$(grep -c edited "$p"); echo "edited $((n+1))" >> "$p"; done\n' > "$OUT/run/editor.sh"; chmod +x "$OUT/run/editor.sh"
printf '[Desktop Entry]\nType=Application\nName=DkTestEditor\nExec=%s %%F\n' "$OUT/run/editor.sh" > "$DK_E2E_PICK_APP"
else
export DK_E2E_PICK_APP="$OUT/run/DkTestEditor.app"
osacompile -o "$DK_E2E_PICK_APP" -e 'on open fs
  repeat with f in fs
    set p to quoted form of POSIX path of f
    do shell script "n=$(grep -c edited " & p & "); echo edited $((n+1)) >> " & p
  end repeat
end open' && plutil -insert LSUIElement -bool true "$DK_E2E_PICK_APP/Contents/Info.plist" && codesign --force --sign - "$DK_E2E_PICK_APP" 2>/dev/null
fi

# dk-curl while the app runs.
(
  export DK_DATA_DIR="$OUT/run/app"
  for i in $(seq 1 400); do "$ROOT/bin/dk-curl" -sf -o /dev/null ./ 2>/dev/null; [ $? -eq 0 ] && break; b=$(cat "$DK_DATA_DIR/pod/base-url" 2>/dev/null) && curl -sf "$b/livez" >/dev/null && break; sleep 0.5; done
  code() { "$ROOT/bin/dk-curl" -s -o /dev/null -w '%{http_code}' "$@"; }
  echo "$(code ./public/) $(code ./profile/card) $(code /me/settings/prefs.ttl) $(code -X PUT -H 'Content-Type: text/turtle' --data '<a> <b> <c>.' ./public/x.ttl) $("$ROOT/bin/dk-curl" https://example.org/ >/dev/null 2>&1; echo $?)" > "$OUT/dk-curl.txt"
) &
CURL=$!
"$ROOT/scripts/e2e.sh" "$APP" "${SCEN[@]}"
FAILED=$?
kill $CURL 2>/dev/null
got=$(cat "$OUT/dk-curl.txt" 2>/dev/null); want="200 200 401 401 2"
[ "$got" = "$want" ] && echo "dk-curl: public 200, profile 200, private 401, write 401, other server refused: ok" || { echo "dk-curl FAIL: got '$got', expected '$want'"; FAILED=1; }
case " ${SCEN[*]} " in *" 37-settings-rdf "*)
  python3 - "$OUT" <<'PY' || FAILED=1
import pathlib, sys
out = pathlib.Path(sys.argv[1])
bad = 0
for p in (out / "shots/data-kitchen-settings.ttl", out / "run/app/config/config.ttl"):
    t = p.read_text() if p.exists() else ""
    ok = ":Settings" in t and "schema:ItemList" in t and not any(w in t for w in (":password", "hunter2", "token", "ownerWebId"))
    print(f"{p.name}: {'ok' if ok else 'FAIL'}"); bad += not ok
sys.exit(1 if bad else 0)
PY
esac
[ $FAILED -eq 0 ] && echo "TOOLS PASS" || echo "TOOLS FAIL"
exit $FAILED
