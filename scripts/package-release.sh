#!/bin/bash
# scripts/package-release.sh <version> — copy the built bundle to release/<version>/ and sign it.
#
# The bundle in src-tauri/target/release/bundle/macos is not validly signed (codesign --verify
# --deep --strict fails on it: the sidecar is added after linking). This copies it with ditto, signs
# the sidecar sparq-lws-core first and then the .app, ad hoc (no certificate), verifies the result
# and runs scripts/check-release.sh on it. Refuses to touch an existing release/<version>/.
# Nothing is installed.
#
# Build first with the paths of this machine left out:
#   RUSTFLAGS="--remap-path-prefix=$HOME=~" VITE_DK_OFF_FEATURES=transfer,notes,e2e pnpm tauri build --bundles app
# It also adds the licence texts, for which SPARQ_SRC=<sparq checkout> is needed (those of the pod server), replaces
# the home folder in the pod server's paths and refuses any file that still names it. The files for a public download
# (.dmg, .zip, SHA256SUMS.txt) are made only from a build without the notes tool, which is not public, and without
# the test runner: "notes" and "e2e" switched off as above.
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
[ -f "${SPARQ_SRC:-}/crates/sparq-lws-core/Cargo.toml" ] || { echo "SPARQ_SRC must name the sparq checkout of the pod server: its licence texts belong in the app"; exit 2; }
SRC="$ROOT/src-tauri/target/release/bundle/macos/Data Kitchen.app"
DEST_DIR="$ROOT/release/$VERSION"
DEST="$DEST_DIR/Data Kitchen.app"
[ -d "$SRC" ] || { echo "no bundle at $SRC (run the release build first)"; exit 2; }
[ -e "$DEST_DIR" ] && { echo "release/$VERSION exists already; not overwriting it"; exit 3; }
built=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$SRC/Contents/Info.plist")
[ "$built" = "$VERSION" ] || { echo "the bundle is version $built, not $VERSION"; exit 4; }
check_off "$SRC/Contents/MacOS/data-kitchen" || exit 5
OFF=",$(check_off "$SRC/Contents/MacOS/data-kitchen" | sed 's/.*\[\(.*\)\]/\1/'),"
off() { case "$OFF" in (*",$1,"*) return 0;; (*) return 1;; esac; }

mkdir -p "$DEST_DIR"
ditto "$SRC" "$DEST"
xattr -cr "$DEST"
# Only source paths in error messages; the same length, so nothing in the file moves.
python3 - "$DEST/Contents/MacOS/sparq-lws-core" "$HOME" <<'PY'
import sys
path, home = sys.argv[1], sys.argv[2].encode()
b = open(path, "rb").read(); n = b.count(home)
stand_in = (b"/Users/builder" + b"_" * len(home))[:len(home)]
open(path, "r+b").write(b.replace(home, stand_in)); print(f"pod server: home folder replaced in {n} paths")
PY
# Debug symbols name the build folders; the build leaves them in when cargo's own strip is switched off.
/usr/bin/strip -S "$DEST/Contents/MacOS/data-kitchen" 2>/dev/null
mkdir -p "$DEST/Contents/Resources"
python3 "$ROOT/scripts/licenses.py" "$DEST/Contents/Resources/LICENSES.txt" "$SPARQ_SRC" $(off notes && echo annotate-widget)
if grep -rlaF "$HOME" "$DEST"; then echo "REFUSED: these files name the home folder of this machine"; exit 6; fi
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
  if off notes; then
    echo "annotate-widget: not in this build"
  elif [ -d "$AW" ]; then
    echo "annotate-widget/dist: $(cd "$AW" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1) ($(find "$AW" -type f | wc -l | tr -d ' ') files)"
    (cd "$AW" && find . -type f | LC_ALL=C sort | xargs shasum -a 256)
  else
    echo "annotate-widget/dist: not present"
  fi
  AL="$ROOT/../annotate-widget/lib"
  if off notes; then :; elif [ -d "$AL" ]; then
    echo "annotate-widget/lib: $(cd "$AL" && find . -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1) ($(find "$AL" -type f | wc -l | tr -d ' ') files)"
    (cd "$AL" && find . -type f | LC_ALL=C sort | xargs shasum -a 256)
  else
    echo "annotate-widget/lib: not present"
  fi
} > "$DEST_DIR/BUILD-INFO.txt"
grep -E "^(version|switched|annotate-widget/)" "$DEST_DIR/BUILD-INFO.txt"

off notes && off e2e || { echo "no download files: this build has the notes tool or the test runner in it"; exit 0; }
NAME="Data-Kitchen-$VERSION-macos-$(uname -m)"
STAGE="$(mktemp -d)"
ditto "$DEST" "$STAGE/Data Kitchen.app"
ln -s /Applications "$STAGE/Applications"
cp "$DEST/Contents/Resources/LICENSES.txt" "$STAGE/Licences.txt"
hdiutil create -quiet -volname "Data Kitchen $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO "$DEST_DIR/$NAME.dmg"
rm -rf "$STAGE"
ditto -c -k --norsrc --noextattr --keepParent "$DEST" "$DEST_DIR/$NAME.zip"
(cd "$DEST_DIR" && shasum -a 256 "$NAME.dmg" "$NAME.zip" | tee SHA256SUMS.txt)
