#!/usr/bin/env python3
"""Preset config for test runs (scripts/e2e.sh, scripts/visual.sh): nothing points at a real person's
pod or login provider, so a fresh test app never contacts them, not even anonymously.

usage: e2e-config.py <data-dir> [issuer] [owner-webid]"""
import json, os, sys

data, issuer, owner = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else ''), (sys.argv[3] if len(sys.argv) > 3 else '')
cfg_dir = os.path.join(data, 'config')
os.makedirs(cfg_dir, exist_ok=True)
path = os.path.join(cfg_dir, 'config.json')
if os.path.exists(path):
    sys.exit(0)  # later scenarios of the same run keep what the earlier ones saved
cfg = {
    'version': 1,
    'home': './',
    'remoteBase': '',
    'lastIssuer': issuer,
    'issuers': [{'name': 'Test provider', 'uri': issuer}] if issuer else [],
    'bookmarks': [
        {'id': 'bm-local-pod', 'label': 'Local pod', 'uri': './'},
        {'id': 'bm-local-public', 'label': 'Local pod: public files', 'uri': './public/'},
    ],
    'panes': {'enabled': False, 'urls': []},
    'pod': {'autostart': True, 'ownerWebId': owner, 'trustedIssuers': [issuer] if issuer else [], 'ssrfAllowIpv4': ''},
}
with open(path, 'w') as f:
    json.dump(cfg, f, indent=2)
