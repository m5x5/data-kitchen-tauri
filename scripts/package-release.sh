#!/bin/bash
# scripts/package-release.sh <version> — copy the built bundle to release/<version>/ and sign it.
#
# The bundle in src-tauri/target/release/bundle/macos is not validly signed (codesign --verify
# --deep --strict fails on it: the sidecar is added after linking). This copies it with ditto, signs
# the sidecar sparq-lws-core first and then the .app, ad hoc (no certificate), verifies the result
# and runs scripts/check-release.sh on it. Refuses to touch an existing release/<version>/.
# Nothing is installed.
#
# 2.1.0 rule: "Copy and sync" (src/features/transfer) has known data-loss bugs, so a bundle whose
# frontend was not built with VITE_DK_OFF_FEATURES containing "transfer" is refused. The check reads
# the list that build.rs put into the binary (BUILD_OFF_FEATURES in src-tauri/src/lib.rs), not the
# environment. Drop REQUIRED_OFF for 2.2.0 by an explicit change.
#   scripts/package-release.sh --check-binary <data-kitchen binary>   only the check (tests/package-release.test.ts)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REQUIRED_OFF="transfer"
check_off() {
  local list
  list=$(strings -a "$1" | grep -o 'dk-bundle-off-features=\[[^]]*\]' | head -1 | sed 's/.*=\[\(.*\)\]/\1/') || true
  [ -n "$(strings -a "$1" | grep -o 'dk-bundle-off-features=\[' | head -1)" ] || { echo "REFUSED: $1 has no record of switched-off features (built before this rule, or not by build.rs)"; return 5; }
  for f in $REQUIRED_OFF; do
    case ",$list," in (*",$f,"*) ;; (*) echo "REFUSED: the bundle was built with '$f' switched on (switched off: [${list}]); build with VITE_DK_OFF_FEATURES=$f"; return 5;; esac
  done
  echo "switched off in the bundle: [$list]"
}
if [ "${1:-}" = "--check-binary" ]; then check_off "${2:?binary}"; exit $?; fi
VERSION="${1:?usage: scripts/package-release.sh <version>}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a version: $VERSION"; exit 2; }
SRC="$ROOT/src-tauri/target/release/bundle/macos/Data Kitchen.app"
DEST_DIR="$ROOT/release/$VERSION"
DEST="$DEST_DIR/Data Kitchen.app"
[ -d "$SRC" ] || { echo "no bundle at $SRC (run the release build first)"; exit 2; }
[ -e "$DEST_DIR" ] && { echo "release/$VERSION exists already; not overwriting it"; exit 3; }
built=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$SRC/Contents/Info.plist")
[ "$built" = "$VERSION" ] || { echo "the bundle is version $built, not $VERSION"; exit 4; }
check_off "$SRC/Contents/MacOS/data-kitchen" || exit 5

mkdir -p "$DEST_DIR"
ditto "$SRC" "$DEST"
codesign --force --sign - "$DEST/Contents/MacOS/sparq-lws-core"
codesign --force --sign - "$DEST"
codesign --verify --deep --strict --verbose=2 "$DEST"
echo "verify: rc $?"
"$ROOT/scripts/check-release.sh" "$DEST/Contents/MacOS/data-kitchen"
echo "== $DEST"
du -sh "$DEST"
shasum -a 256 "$DEST/Contents/MacOS/data-kitchen" "$DEST/Contents/MacOS/sparq-lws-core"
codesign -dv "$DEST" 2>&1 | grep -E "^(Identifier|Signature|CDHash)"
# ../annotate-widget/dist is linked into the notes tool and has no git: record what was used.
AW="$ROOT/../annotate-widget/dist"
{
  echo "version $VERSION, packaged $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  check_off "$DEST/Contents/MacOS/data-kitchen"
  (cd "$DEST/Contents/MacOS" && shasum -a 256 data-kitchen sparq-lws-core)
  if [ -d "$AW" ]; then
    echo "annotate-widget/dist: $(cd "$AW" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1) ($(find "$AW" -type f | wc -l | tr -d ' ') files)"
    (cd "$AW" && find . -type f | LC_ALL=C sort | xargs shasum -a 256)
  else
    echo "annotate-widget/dist: not present"
  fi
  AL="$ROOT/../annotate-widget/lib"
  if [ -d "$AL" ]; then
    echo "annotate-widget/lib: $(cd "$AL" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1) ($(find "$AL" -type f | wc -l | tr -d ' ') files)"
    (cd "$AL" && find . -type f | LC_ALL=C sort | xargs shasum -a 256)
  else
    echo "annotate-widget/lib: not present"
  fi
} > "$DEST_DIR/BUILD-INFO.txt"
grep -E "^(version|switched|annotate-widget/)" "$DEST_DIR/BUILD-INFO.txt"
