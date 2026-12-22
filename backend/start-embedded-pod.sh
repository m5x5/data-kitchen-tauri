#!/bin/bash
# start-embedded-pod.sh <datadir> <port> <ownerWebId> <trustedIssuers> [podName]
#
# Starts an app-private sparq Solid pod (sparq-lws-core, embedded engine) on http://127.0.0.1:<port>/,
# seeding <datadir>/root/<podName>/ on first start. Runs in the FOREGROUND (exec) so a supervisor
# (Tauri sidecar, verify-backend.sh) owns the PID. Ready when stdout prints the line
#   SOLID_SERVER_READY <url>        (SOLID_SERVER_READY_STDOUT=1)
# or when GET http://127.0.0.1:<port>/livez answers 200.
#
#   <datadir>         app data dir; the pod lives in <datadir>/root (durable plain files, CSS layout)
#                     and <datadir>/blobs (hard links into root, rebuilt at every start)
#   <port>            TCP port on 127.0.0.1 chosen by the app (keep it stable; a change is handled by
#                     rebase-pod.mjs, which rewrites the old origin in the stored RDF files)
#   <ownerWebId>      https WebID that owns the pod (ACLs grant it Read/Write/Control)
#   <trustedIssuers>  comma-separated Solid-OIDC issuers whose DPoP tokens are accepted
#   [podName]         path segment of the pod (default "me")
#
# Optional env (passed through):
#   DK_SPARQ_BIN            path to sparq-lws-core (default: ./bin/sparq-lws-core next to this script)
#   DK_EXTRA_CA_FILE        PEM with extra CA roots for HTTPS fetches of issuer discovery/JWKS/WebID
#                           (needed for the self-signed localhost test IdP; harmless otherwise)
#   DK_ALLOW_LOOPBACK=1     let the verifier fetch issuer/WebID from loopback addresses (test IdP on
#                           localhost). Default: 1 when any trusted issuer is on localhost/127.0.0.1.
#   DK_SSRF_ALLOW_IPV4      extra IPv4s the verifier may fetch from (e.g. tailnet 100.x of the real IdP)
#   DK_SEED_SAMPLES         samples dir for seed-pod.mjs, or "none"
#   DK_CORS_ORIGINS         SOLID_SERVER_CORS_ORIGINS (unset = sparq default, reflects any Origin)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 4 ] || { sed -n '2,27p' "$0" >&2; exit 2; }
DATADIR="$1"; PORT="$2"; OWNER="$3"; ISSUERS="$4"; NAME="${5:-me}"
BIN="${DK_SPARQ_BIN:-$HERE/bin/sparq-lws-core}"
[ -x "$BIN" ] || { echo "start-embedded-pod: no sparq-lws-core at $BIN" >&2; exit 2; }

mkdir -p "$DATADIR/root" "$DATADIR/blobs"
# Seed once (idempotent: an existing <root>/<name>/ is left alone).
node "$HERE/seed-pod.mjs" --root "$DATADIR/root" --owner "$OWNER" --name "$NAME" \
  ${DK_SEED_SAMPLES:+--samples "$DK_SEED_SAMPLES"} >&2
# PATCHed documents are stored with absolute IRIs of the current origin: rewrite them if the port changed.
node "$HERE/rebase-pod.mjs" --root "$DATADIR/root" --base-file "$DATADIR/base-url" --base "http://127.0.0.1:$PORT" >&2

export PSS_SPARQ_BACKEND=embedded
export SOLID_SERVER_BIND="127.0.0.1:$PORT"
# 127.0.0.1, not localhost: DPoP htu and every ACL/container IRI are compared against this exact origin.
export SOLID_SERVER_BASE_URL="http://127.0.0.1:$PORT"
export SOLID_SERVER_IMPORT_CSS_DIR="$DATADIR/root"
export SOLID_SERVER_CSS_MIRROR_DIR="$DATADIR/root"
export SOLID_SERVER_BLOB_DIR="$DATADIR/blobs"
export SOLID_SERVER_TRUSTED_ISSUER="$ISSUERS"
# CSS (and most Solid IdPs) put "solid" in aud, not the RS URL.
export SOLID_SERVER_AUDIENCE=solid
# @inrupt/solid-client-authn-* DPoP proofs carry no `ath`; the live M2 pod runs with this too.
export SOLID_SERVER_ALLOW_MISSING_ATH=1
export SOLID_SERVER_READY_STDOUT=1
export SOLID_SERVER_MAX_BODY_BYTES="${DK_MAX_BODY_BYTES:-268435456}"
[ -n "${DK_CORS_ORIGINS:-}" ] && export SOLID_SERVER_CORS_ORIGINS="$DK_CORS_ORIGINS"
[ -n "${DK_EXTRA_CA_FILE:-}" ] && export SOLID_SERVER_EXTRA_CA_FILE="$DK_EXTRA_CA_FILE"
[ -n "${DK_SSRF_ALLOW_IPV4:-}" ] && export SOLID_OIDC_SSRF_ALLOW_IPV4="$DK_SSRF_ALLOW_IPV4"
if [ -z "${DK_ALLOW_LOOPBACK:-}" ]; then
  case ",$ISSUERS" in *//localhost[:/]*|*//127.0.0.1[:/]*) DK_ALLOW_LOOPBACK=1 ;; *) DK_ALLOW_LOOPBACK=0 ;; esac
fi
[ "$DK_ALLOW_LOOPBACK" = 1 ] && export SOLID_SERVER_ALLOW_LOOPBACK=1
# Several clients (data browser panes, notifications) hold sockets; launchd/Finder default is 256.
ulimit -n 8192 2>/dev/null || true
exec "$BIN"
