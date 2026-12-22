#!/bin/bash
# scripts/measure.sh <label> <command…> — start an app the same way for every app, and measure:
#   start:  ms from launch until its first window is on screen (CGWindowList, scripts/window-id.swift)
#   memory: after SETTLE seconds, the summed RSS of the app's process tree plus the WebKit helper
#           processes (WebContent, Networking, GPU) started after the launch, since WKWebView's
#           helpers are not children of the app. Electron's renderers are children, so they count
#           through the tree.
# Then the app is stopped (TERM, by PID). Run it with nothing else starting at the same time.
# Prints one line: label start_ms rss_mb processes.
set -uo pipefail
LABEL="$1"; shift
SETTLE="${SETTLE:-15}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SW="$ROOT/scripts/window-id.swift"
t0=$(python3 -c 'import time; print(int(time.time()*1000))')
since=$(date +%s)
"$@" >/dev/null 2>&1 &
pid=$!
start_ms=-1
for i in $(seq 1 600); do
  for p in $pid $(pgrep -P $pid); do
    if swift "$SW" "$p" >/dev/null 2>&1; then
      start_ms=$(( $(python3 -c 'import time; print(int(time.time()*1000))') - t0 )); break 2
    fi
  done
  sleep 0.05
done
sleep "$SETTLE"
tree() { echo "$1"; for c in $(pgrep -P "$1"); do tree "$c"; done; }
pids=$(tree $pid)
# WebKit helpers started after the launch (ps lstart → epoch).
helpers=$(ps -axo pid=,lstart=,comm= | while read -r p d1 d2 d3 d4 d5 comm; do
  case "$comm" in (*com.apple.WebKit.*) ;; (*) continue;; esac
  st=$(date -j -f "%a %b %d %T %Y" "$d1 $d2 $d3 $d4 $d5" +%s 2>/dev/null || echo 0)
  [ "$st" -ge "$since" ] && echo "$p"
done)
all=$(echo $pids $helpers | tr ' ' '\n' | sort -u | tr '\n' ' ')
rss_kb=0; n=0
for p in $all; do r=$(ps -o rss= -p "$p" 2>/dev/null | tr -d ' '); [ -n "$r" ] && { rss_kb=$((rss_kb + r)); n=$((n+1)); }; done
kill -TERM $pid 2>/dev/null; sleep 2; kill -0 $pid 2>/dev/null && kill -KILL $pid
printf '%s start_ms=%s rss_mb=%s processes=%s\n' "$LABEL" "$start_ms" "$((rss_kb / 1024))" "$n"
