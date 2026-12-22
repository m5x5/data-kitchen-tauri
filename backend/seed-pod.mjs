#!/usr/bin/env node
// seed-pod.mjs — write the initial files of an app-private Data Kitchen pod in the CSS file layout that
// sparq-lws-core imports at boot (SOLID_SERVER_IMPORT_CSS_DIR) and mirrors every write back into
// (SOLID_SERVER_CSS_MIRROR_DIR). The plain files ARE the durable copy of the pod.
//
// Usage:
//   node seed-pod.mjs --root <datadir>/root --owner <https WebID> [--name me] [--samples <myPod dir>|none]
//                     [--force] [--json]
//
// - Idempotent: if <root>/<name>/ already exists, nothing is written (exit 0, "exists") unless --force,
//   which rewrites the seed files (profile, ACLs, settings) but never deletes user data.
// - Every IRI inside the seeded documents is RELATIVE except the owner WebID, so the data does not
//   depend on the port or host the pod is served at (sparq parses each document against its own URL).
// - Layout written (relative to <root>):
//     .acl                                   root: owner Read/Write/Control (+ default), nothing public
//     <name>/.acl                            pod: owner Read/Write/Control (+ default)
//     <name>/profile/.acl                    owner full + public Read (+ default)
//     <name>/profile/card$.ttl               local profile document (#me), points at storage, type indexes
//     <name>/settings/.acl                   owner only
//     <name>/settings/prefs.ttl              preferences file
//     <name>/settings/publicTypeIndex.ttl    (+ .acl: public Read)
//     <name>/settings/privateTypeIndex.ttl
//     <name>/public/.acl                     owner full + public Read (+ default)
//     <name>/public/...                      data-kitchen sample files (unless --samples none)
//     <name>/inbox/.acl                      owner full + public Append
//     <name>/favicon.ico, favicon.png (+ .acl public Read) when the samples dir has them
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const root = opt('root');
const owner = opt('owner');
const name = opt('name', 'me');
const samples = opt('samples', path.join(import.meta.dirname, '../src-tauri/resources/seed-template/me'));
const force = flag('force');

function die(msg) { console.error(`seed-pod: ${msg}`); process.exit(2); }
if (!root) die('--root <dir> is required');
if (!owner) die('--owner <WebID> is required');
let ownerUrl;
try { ownerUrl = new URL(owner); } catch { die(`owner WebID is not a URL: ${owner}`); }
if (ownerUrl.protocol !== 'https:') die(`owner WebID must be https: (sparq only accepts https WebIDs in tokens): ${owner}`);
if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) die(`pod name must be a simple path segment: ${name}`);

const pod = path.join(root, name);
if (fs.existsSync(pod) && !force) {
  out({ status: 'exists', pod });
  process.exit(0);
}

const written = [];
function put(rel, body) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  written.push(rel);
}
function mkdir(rel) { fs.mkdirSync(path.join(root, rel), { recursive: true }); }

const O = `<${owner}>`;
const P = `@prefix acl: <http://www.w3.org/ns/auth/acl#>.\n@prefix foaf: <http://xmlns.com/foaf/0.1/>.\n\n`;
const ownerAuth = (target, dflt = true) =>
  `<#owner> a acl:Authorization;\n    acl:agent ${O};\n    acl:accessTo <${target}>;\n${dflt ? `    acl:default <${target}>;\n` : ''}    acl:mode acl:Read, acl:Write, acl:Control.\n`;
const publicAuth = (target, mode = 'acl:Read', dflt = true) =>
  `\n<#public> a acl:Authorization;\n    acl:agentClass foaf:Agent;\n    acl:accessTo <${target}>;\n${dflt ? `    acl:default <${target}>;\n` : ''}    acl:mode ${mode}.\n`;

// Root of the server: only the owner. (The pod lives one level down, like data-kitchen's /<name>/.)
if (!fs.existsSync(path.join(root, '.acl')) || force) {
  put('.acl', `# Server root: owner only.\n${P}${ownerAuth('./')}`);
}
put(`${name}/.acl`, `# Pod root: the owner has full control; everything inherits this unless a folder has its own .acl.\n${P}${ownerAuth('./')}`);

put(`${name}/profile/.acl`, `# Profile folder: public read, owner full control.\n${P}${ownerAuth('./')}${publicAuth('./')}`);
put(`${name}/profile/card$.ttl`, `@prefix : <#>.
@prefix foaf: <http://xmlns.com/foaf/0.1/>.
@prefix solid: <http://www.w3.org/ns/solid/terms#>.
@prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
@prefix schema: <http://schema.org/>.
@prefix space: <http://www.w3.org/ns/pim/space#>.
@prefix ldp: <http://www.w3.org/ns/ldp#>.
@prefix owl: <http://www.w3.org/2002/07/owl#>.

<> a foaf:PersonalProfileDocument; foaf:maker :me; foaf:primaryTopic :me.

# The local profile of this app-private pod. The identity that LOGS IN (and owns every ACL here) is the
# https WebID in owl:sameAs: sparq only accepts https WebIDs in access tokens, and this pod is served
# over plain http on loopback.
:me
    a schema:Person, foaf:Person;
    vcard:fn "Local Data Kitchen User";
    foaf:name "Local Data Kitchen User";
    owl:sameAs ${O};
    ldp:inbox <../inbox/>;
    space:preferencesFile <../settings/prefs.ttl>;
    space:storage <../>;
    solid:account <../>;
    solid:privateTypeIndex <../settings/privateTypeIndex.ttl>;
    solid:publicTypeIndex <../settings/publicTypeIndex.ttl>.
`);

put(`${name}/settings/.acl`, `# Settings: private to the owner.\n${P}${ownerAuth('./')}`);
put(`${name}/settings/prefs.ttl`, `@prefix dct: <http://purl.org/dc/terms/>.
@prefix solid: <http://www.w3.org/ns/solid/terms#>.
@prefix space: <http://www.w3.org/ns/pim/space#>.

<> a space:ConfigurationFile; dct:title "Preferences file".

<../profile/card#me>
    solid:privateTypeIndex <privateTypeIndex.ttl>;
    solid:publicTypeIndex <publicTypeIndex.ttl>.
`);
put(`${name}/settings/publicTypeIndex.ttl`, `@prefix solid: <http://www.w3.org/ns/solid/terms#>.
@prefix bookm: <http://www.w3.org/2002/01/bookmark#>.

<> a solid:TypeIndex, solid:ListedDocument.

<#Bookmark> a solid:TypeRegistration;
    solid:forClass bookm:Bookmark;
    solid:instance <../public/bookmarks.ttl>.
`);
put(`${name}/settings/publicTypeIndex.ttl.acl`, `# Public type index: public read.\n${P}${ownerAuth('./publicTypeIndex.ttl', false)}${publicAuth('./publicTypeIndex.ttl', 'acl:Read', false)}`);
put(`${name}/settings/privateTypeIndex.ttl`, `@prefix solid: <http://www.w3.org/ns/solid/terms#>.\n\n<> a solid:TypeIndex, solid:UnlistedDocument.\n`);

put(`${name}/public/.acl`, `# Public folder: anyone can read, the owner has full control.\n${P}${ownerAuth('./')}${publicAuth('./')}`);
put(`${name}/public/bookmarks.ttl`, `@prefix bookm: <http://www.w3.org/2002/01/bookmark#>.\n@prefix dct: <http://purl.org/dc/terms/>.\n\n<> dct:title "Bookmarks".\n`);
put(`${name}/inbox/.acl`, `# Inbox: anyone may append (send a notification), only the owner reads.\n${P}${ownerAuth('./')}${publicAuth('./', 'acl:Append')}`);

// data-kitchen's sample files (public/…, common/css/…, favicons), copied byte for byte except Turtle,
// whose absolute-path references are made relative.
let copied = 0;
if (samples !== 'none' && fs.existsSync(samples)) {
  const copyTree = (srcRel, dstRel) => {
    const src = path.join(samples, srcRel);
    if (!fs.existsSync(src)) return;
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.name === '.acl' || e.name.endsWith('.acl') || e.name === '.DS_Store') continue;
      const s = path.join(srcRel, e.name), d = path.join(dstRel, e.name);
      if (e.isDirectory()) { mkdir(d); copyTree(s, d); continue; }
      let body = fs.readFileSync(path.join(samples, s));
      if (e.name.endsWith('.ttl')) body = Buffer.from(body.toString('utf8').replaceAll('</profile/card#>', '<../profile/card#>'));
      if (!fs.existsSync(path.join(root, d)) || force) { put(d, body); copied++; }
    }
  };
  copyTree('public', `${name}/public`);
  copyTree('common', `${name}/common`);
  for (const f of ['favicon.ico', 'favicon.png']) {
    if (fs.existsSync(path.join(samples, f))) { put(`${name}/${f}`, fs.readFileSync(path.join(samples, f))); copied++; }
  }
  for (const f of ['favicon.ico', 'favicon.png']) {
    if (fs.existsSync(path.join(root, name, f))) {
      put(`${name}/${f}.acl`, `# ${f}: public read.\n${P}${ownerAuth(`./${f}`, false)}${publicAuth(`./${f}`, 'acl:Read', false)}`);
    }
  }
  mkdir(`${name}/common`);
}

out({ status: 'seeded', pod, owner, files: written.length, samplesCopied: copied });

function out(o) {
  if (flag('json')) console.log(JSON.stringify(o));
  else console.log(`seed-pod: ${o.status} ${o.pod}${o.files ? ` (${o.files} files, ${o.samplesCopied} samples)` : ''}`);
}
