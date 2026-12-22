#!/bin/bash
# start-test-idp.sh <datadir> <port>
#
# Local Solid-OIDC TEST identity provider: Community Solid Server 7.3.1 over HTTPS on
# https://localhost:<port>/ (listening on 127.0.0.1 only), file backend in <datadir>/css, with two seeded
# test accounts: the owner (email/password + pod "test", WebID https://localhost:<port>/test/profile/card#me)
# and a second, unrelated user (pod "other") for 403 checks.
# TEST ONLY — never put real credentials here.
#
# HTTPS is required: sparq only accepts https WebIDs in access tokens. The certificate is signed by the
# test-only CA in tls/ca.pem; clients must trust it (Node: NODE_EXTRA_CA_CERTS=tls/ca.pem,
# sparq: SOLID_SERVER_EXTRA_CA_FILE=tls/ca.pem).
#
# The test accounts' credentials are created on first start and kept in <datadir>/test-account.json
# (random passwords): { email, password, podName, webId, other: { email, password, podName, webId } }.
# Runs in the foreground (exec); ready when
#   GET https://localhost:<port>/.well-known/openid-configuration  answers 200.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 2 ] || { sed -n '2,18p' "$0" >&2; exit 2; }
DATADIR="$1"; PORT="$2"
mkdir -p "$DATADIR/css"
ACC="$DATADIR/test-account.json"
if [ ! -f "$ACC" ]; then
  cat > "$ACC" <<JSON
{ "email": "dk-test@example.com", "password": "dk-test-$(openssl rand -hex 12)", "podName": "test",
  "webId": "https://localhost:$PORT/test/profile/card#me",
  "other": { "email": "dk-other@example.com", "password": "dk-other-$(openssl rand -hex 12)", "podName": "other",
             "webId": "https://localhost:$PORT/other/profile/card#me" } }
JSON
  chmod 600 "$ACC"
fi
# CSS seeding format: [{ email, password, pods: [{ name }] }]; re-seeding an existing account only warns.
node -e '
const a = require(process.argv[1]);
require("fs").writeFileSync(process.argv[2], JSON.stringify([a, a.other].map((u) => ({ email: u.email, password: u.password, pods: [{ name: u.podName }] }))));
' "$ACC" "$DATADIR/seed.json"
chmod 600 "$DATADIR/seed.json"
cd "$HERE/test-idp"
exec node start.mjs \
  -c "$HERE/test-idp/node_modules/@solid/community-server/config/https-file-cli.json" \
  --httpsKey "$HERE/tls/localhost.key" --httpsCert "$HERE/tls/localhost.pem" \
  -f "$DATADIR/css" -p "$PORT" -b "https://localhost:$PORT/" \
  --seedConfig "$DATADIR/seed.json" -l "${DK_IDP_LOG_LEVEL:-warn}"
