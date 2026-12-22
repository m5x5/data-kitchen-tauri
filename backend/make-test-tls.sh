#!/bin/bash
# Makes a throwaway CA and a localhost certificate for the test login provider, if they are missing.
# Test only: never add this CA to a keychain. The CA's key is deleted right after signing.
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)/tls"
[ -f "$D/ca.pem" ] && [ -f "$D/localhost.key" ] && [ -f "$D/localhost.pem" ] && exit 0
umask 077; mkdir -p "$D"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Data Kitchen TEST-ONLY local CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
  -keyout "$T/ca.key" -out "$T/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$T/localhost.key" -out "$T/localhost.csr" 2>/dev/null
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' > "$T/ext"
openssl x509 -req -in "$T/localhost.csr" -CA "$T/ca.pem" -CAkey "$T/ca.key" -CAcreateserial -days 3650 -extfile "$T/ext" -out "$T/localhost.pem" 2>/dev/null
mv "$T/localhost.key" "$T/localhost.pem" "$T/ca.pem" "$D/"
echo "made test certificates in $D"
