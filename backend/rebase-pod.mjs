#!/usr/bin/env node
// rebase-pod.mjs — keep an app-private pod's files valid when its base URL (port) changes.
//
//   node rebase-pod.mjs --root <datadir>/root --base-file <datadir>/base-url --base http://127.0.0.1:<port>
//
// Why: sparq stores what clients PUT verbatim, but after a PATCH it re-serialises the document with
// ABSOLUTE IRIs (http://127.0.0.1:<port>/…), and the CSS mirror writes that into <datadir>/root. If
// the pod later starts on another port, those self-references would point at the old origin. This
// script remembers the last base URL in <base-file> (outside root/, so it is not imported as a
// resource) and, when it differs, rewrites "<old>/" → "<new>/" in every RDF text file under root/.
// Must run BEFORE sparq starts (sparq loads root/ into memory at boot). Idempotent.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const root = opt('root'), baseFile = opt('base-file'), base = opt('base')?.replace(/\/+$/, '');
if (!root || !baseFile || !base) { console.error('usage: rebase-pod.mjs --root <dir> --base-file <file> --base <url>'); process.exit(2); }

const old = fs.existsSync(baseFile) ? fs.readFileSync(baseFile, 'utf8').trim().replace(/\/+$/, '') : null;
if (old === base) { console.log(`rebase-pod: base unchanged (${base})`); process.exit(0); }
let files = 0, changed = 0;
if (old) {
  const RDF = /\.(ttl|acl|n3|nt|nq|trig|jsonld|rdf|owl)$/i;
  const from = `${old}/`, to = `${base}/`;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!RDF.test(e.name)) continue;
      files++;
      const s = fs.readFileSync(p, 'utf8');
      if (!s.includes(from)) continue;
      const tmp = `${p}.rebase-tmp`;
      fs.writeFileSync(tmp, s.split(from).join(to));
      fs.renameSync(tmp, p); // new inode: never edits a blob hard link in place
      changed++;
    }
  };
  walk(root);
}
fs.writeFileSync(baseFile, `${base}\n`);
console.log(old ? `rebase-pod: ${old} → ${base}: ${changed} of ${files} RDF files rewritten` : `rebase-pod: base recorded (${base})`);
