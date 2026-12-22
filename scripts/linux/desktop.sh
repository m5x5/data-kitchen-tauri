#!/bin/bash
# scripts/linux/desktop.sh <command…> — run a command on a virtual desktop: X server, window manager, a session
# bus and an unlocked, empty keyring (Secret Service) of its own. With
# KEYRING=none there is none, and the bus cannot start one either.
set -euo pipefail
H="$(mktemp -d)"; trap 'code=$?; set +e; fusermount -u "$H/run/doc" 2>/dev/null; rm -rf "$H" 2>/dev/null; exit $code' EXIT # run/doc: mounted by the desktop portal
export XDG_DATA_HOME="$H/data" XDG_CONFIG_HOME="$H/config" XDG_CACHE_HOME="$H/cache" XDG_RUNTIME_DIR="$H/run"
mkdir -p "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
export NO_AT_BRIDGE=1 LIBGL_ALWAYS_SOFTWARE=1 GTK_THEME=Adwaita
BUS=()
if [ "${KEYRING:-yes}" = none ]; then
  printf '<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>' > "$H/bus.conf"
  BUS=(--config-file="$H/bus.conf")
fi
xvfb-run -a -s "-screen 0 1440x960x24" dbus-run-session ${BUS[@]+"${BUS[@]}"} -- bash -c '
  openbox >/dev/null 2>&1 & WM=$!
  if [ "${KEYRING:-yes}" != none ]; then
    printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
    for i in $(seq 50); do printf x | secret-tool store --label=probe dk probe 2>/dev/null && break; sleep 0.2; done
    secret-tool clear dk probe || { echo "no keyring on the virtual desktop" >&2; exit 3; }
  fi
  "$@"; code=$?
  kill $WM 2>/dev/null
  exit $code' desktop "$@"
