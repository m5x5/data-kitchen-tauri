#!/bin/bash
# scripts/linux/inspect.sh <folder with the .deb and the .AppImage> — what is inside the files for download: no test
# code, no private names or paths, the licence texts, the pinned pod server.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IN="$(cd "$1" && pwd)"; W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
fail=0
check() { if [ "$2" = 0 ]; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
dpkg-deb -x "$IN"/*.deb "$W/deb"
chmod +x "$IN"/*.AppImage; (cd "$W" && "$IN"/*.AppImage --appimage-extract >/dev/null && mv squashfs-root appimage)
for d in deb appimage; do
  echo "== $d"
  "$ROOT/scripts/check-release.sh" "$W/$d/usr/bin/data-kitchen"; check "$d: no test code in the app" $?
  a=$(strings -a "$W/$d/usr/bin/data-kitchen" | grep -o 'dk-bundle-off-features=\[[^]]*\]' | head -1)
  [ "$a" = 'dk-bundle-off-features=[transfer,notes,e2e]' ]; check "$d: $a" $?
  [ "$(sha256sum "$W/$d/usr/share/doc/data-kitchen/LICENSES.txt" | cut -d' ' -f1)" = "$LICENSES_SHA256" ]; check "$d: licence texts" $?
  # Packaging tools may add a library path to the pod server, so its bytes can differ in the AppImage.
  if [ "$(sha256sum "$W/$d/usr/bin/sparq-lws-core" | cut -d' ' -f1)" = "$SIDECAR_SHA256" ]; then echo "ok   $d: the pinned pod server"; else echo "note $d: the pod server was changed by packaging ($(readelf -d "$W/$d/usr/bin/sparq-lws-core" | grep -iE 'r(un)?path' || echo 'no library path'))"; [ $d = appimage ]; check "$d: only the AppImage may do that" $?; fi
  # Names of build machines and hosts anywhere; /home/runner is the public CI machine.
  hits=$(grep -rlaE '/Users/[A-Za-z]|[a-z0-9-]+\.ts\.net|ghp_[A-Za-z0-9]{20}|gho_[A-Za-z0-9]{20}' "$W/$d" | sed "s|$W/||")
  [ -z "$hits" ]; check "$d: no private paths, hosts or tokens ${hits:0:400}" $?
  # Libraries of the system carry the keys of their self-tests: a key there must be in Ubuntu's own copy as well.
  keys=""
  while read -r f; do
    sys="$(ldconfig -p | sed -n "s|.*(libc6,x86-64.*) => \(.*/$(basename "$f")\)$|\1|p" | head -1)"
    n=$(strings -a "$f" | grep -c 'BEGIN .*PRIVATE KEY'); m=$([ -n "$sys" ] && strings -a "$sys" | grep -c 'BEGIN .*PRIVATE KEY')
    case "$f" in */usr/bin/*) keys="$keys $f";; *) if [ "$n" = "${m:-none}" ]; then echo "     $(basename "$f"): the same $n self-test keys as in Ubuntu's $sys"; else keys="$keys $f"; fi;; esac
  done < <(grep -rlaE 'BEGIN [A-Z ]*PRIVATE KEY-----[[:space:]]+[A-Za-z0-9+/=]{40}' "$W/$d")
  [ -z "$keys" ]; check "$d: no private keys$keys" $?
  homes=$(grep -rhoaE '/home/[a-z][a-z0-9_-]+' "$W/$d/usr/bin" | sort -u | tr '\n' ' '); echo "     home folders named in the programs: ${homes:-none}"
done
ls "$W/appimage/usr/share/doc" 2>/dev/null | wc -l | sed 's/^/     documentation folders of bundled libraries in the AppImage: /'
find "$W/deb" -type f | sed "s|$W/deb||"
exit $fail
