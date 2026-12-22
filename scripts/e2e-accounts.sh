#!/bin/bash
# scripts/e2e-accounts.sh <debug e2e binary> — accounts end to end: two accounts of the local test
# provider logged in at once, app restart, silent login, forget; then checks from outside the app
# that the provider holds no app login any more and the Keychain no entry.
#
# The Keychain service is derived from the test data dir (src-tauri/src/accounts/vault.rs), so the
# real app's logins are never touched. Entries a failed run leaves behind are deleted.
# e2e.sh starts a copy of the binary under a name of its own: WebKit's Keychain item for stored
# login keys follows the executable name, and "+data-kitchen" belongs to the real app.
main() {
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:?path of a debug binary built with --features e2e}"
export OUT="${OUT:-$ROOT/e2e/out/accounts-$(date +%Y%m%d-%H%M%S)}"
SERVICE="dev.mpeters.datakitchen.logins.$(printf %s "$OUT/run/app" | shasum -a 256 | cut -c1-12)"
# The test provider is also the pod server here and checks tokens by fetching its own address.
"$ROOT/backend/make-test-tls.sh"
export NODE_EXTRA_CA_CERTS="$ROOT/backend/tls/ca.pem"
grep -q 'RUN_NAME="dk-e2e-' "$ROOT/scripts/e2e.sh" || { echo "e2e.sh does not rename the binary; not starting it"; exit 2; }
# Read as a whole first: bash reads a script while running it, and others may edit e2e.sh meanwhile.
bash -c "$(cat "$ROOT/scripts/e2e.sh")" "$ROOT/scripts/e2e.sh" "$APP" ${SCENARIOS:-40-accounts 41-accounts-restart 42-accounts-session}
FAILED=$?
left=0
if [ "$(uname)" = Linux ]; then
  # Control first: an entry of this name would be found.
  printf x | secret-tool store --label=control service "$SERVICE" account control
  secret-tool search --all service "$SERVICE" 2>&1 | grep -q 'account = control' || { echo "cannot read the keyring"; left=1; }
  secret-tool clear service "$SERVICE" account control
  secret-tool search --all service "$SERVICE" 2>&1 | grep -q 'account = ' && left=1
  secret-tool clear service "$SERVICE" 2>/dev/null
else while security find-generic-password -s "$SERVICE" >/dev/null 2>&1; do
  left=$((left+1)); security delete-generic-password -s "$SERVICE" >/dev/null 2>&1 || break
done; fi
echo "Keychain entries left over: $left"
python3 - "$OUT/run/idp/css" <<'PY'
import pathlib, sys
idx = pathlib.Path(sys.argv[1]) / ".internal/accounts/index"
files = list((idx / "webIdLink").glob("*.json"))          # control: the provider's data is where we look
creds = list((idx / "clientCredentials").glob("*.json"))  # one file per app login
print(f"Provider: {len(files)} WebID links, {len(creds)} app logins left")
sys.exit(0 if files and not creds else 1)
PY
[ $? -eq 0 ] && [ $left -eq 0 ] && [ $FAILED -eq 0 ] && { echo "ACCOUNTS PASS"; exit 0; }
echo "ACCOUNTS FAIL"; exit 1
}
main "$@"
