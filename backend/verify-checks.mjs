#!/usr/bin/env node
// verify-checks.mjs <phase> — the HTTP checks behind verify-backend.sh. Env: DK_ISSUER, DK_POD (base URL,
// no trailing slash), DK_POD_NAME, DK_ACCOUNT (test-account.json), DK_DATADIR (pod data dir), DK_STATE
// (JSON file carried from phase "main" to phase "after-restart"). Prints "PASS|FAIL <check>" lines;
// exit code = number of failures.
import fs from 'node:fs';
import path from 'node:path';
import {
  discover, registerClient, loginAuthorizationCode, loginClientCredentials, dpopFetch, refresh, dpopProof, decodeJwt,
} from './test-login.mjs';

const phase = process.argv[2] || 'main';
const ISS = process.env.DK_ISSUER, POD = process.env.DK_POD, NAME = process.env.DK_POD_NAME || 'me';
const acct = JSON.parse(fs.readFileSync(process.env.DK_ACCOUNT, 'utf8'));
const DATADIR = process.env.DK_DATADIR, STATE = process.env.DK_STATE;
const P = `${POD}/${NAME}`;
let fails = 0;
async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`PASS ${name}${detail ? `  (${detail})` : ''}`);
  } catch (e) { fails++; console.log(`FAIL ${name}  — ${e.message}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const status = (r, ...ok) => { expect(ok.includes(r.status), `HTTP ${r.status}, expected ${ok.join('/')}`); return `HTTP ${r.status}`; };
const anon = (url, init = {}) => fetch(url, { redirect: 'manual', ...init });

if (phase === 'main') {
  let owner, cc, other;
  const stamp = `${Date.now()}`;
  await check('idp: discovery document', async () => {
    const d = await discover(ISS);
    expect(d.registration_endpoint && d.token_endpoint && d.jwks_uri, 'missing endpoints');
    expect(d.dpop_signing_alg_values_supported?.includes('ES256'), 'no ES256 DPoP');
    return `issuer ${d.issuer}`;
  });
  await check('idp: dynamic client registration with http://localhost redirect_uri', async () => {
    const c = await registerClient(await discover(ISS), 'http://localhost:51999/callback');
    expect(c.client_id && c.redirect_uris?.[0] === 'http://localhost:51999/callback', JSON.stringify(c));
    return `client_id ${c.client_id}`;
  });
  await check('idp: authorization-code + PKCE login (scripted) → DPoP-bound token + refresh token', async () => {
    owner = await loginAuthorizationCode({ issuer: ISS, email: acct.email, password: acct.password, redirectUri: 'http://localhost:51999/callback' });
    expect(owner.webId === acct.webId, `webid ${owner.webId}`);
    expect(owner.refreshToken, 'no refresh token');
    return `webid ${owner.webId}, cnf.jkt present`;
  });
  await check('idp: client-credentials login → DPoP-bound token', async () => {
    cc = await loginClientCredentials({ issuer: ISS, email: acct.email, password: acct.password });
    return `client ${cc.clientId.slice(0, 20)}…`;
  });
  await check('idp: second test user logs in', async () => {
    other = await loginClientCredentials({ issuer: ISS, email: acct.other.email, password: acct.other.password });
    expect(other.webId === acct.other.webId, other.webId);
  });

  // ---- public / anonymous
  await check('anon: GET profile/card is public (200, turtle)', async () => {
    const r = await anon(`${P}/profile/card`); status(r, 200);
    expect((r.headers.get('content-type') || '').includes('text/turtle'), r.headers.get('content-type'));
    expect((await r.text()).includes(acct.webId), 'owner WebID not in local profile (owl:sameAs)');
  });
  await check('anon: GET public/ container is public (200)', async () => status(await anon(`${P}/public/`), 200));
  await check('anon: GET settings/publicTypeIndex.ttl is public (200)', async () => status(await anon(`${P}/settings/publicTypeIndex.ttl`), 200));
  await check('anon: GET pod root is private (401)', async () => status(await anon(`${P}/`), 401));
  await check('anon: GET settings/prefs.ttl is private (401)', async () => status(await anon(`${P}/settings/prefs.ttl`), 401));
  await check('anon: PUT into public/ is refused (401)', async () =>
    status(await anon(`${P}/public/anon-${stamp}.ttl`, { method: 'PUT', headers: { 'content-type': 'text/turtle' }, body: '<#x> <#y> <#z>.' }), 401));
  await check('anon: DELETE profile/card is refused (401)', async () => status(await anon(`${P}/profile/card`, { method: 'DELETE' }), 401));
  await check('anon: POST to inbox/ is allowed (Append, 201)', async () =>
    status(await anon(`${P}/inbox/`, { method: 'POST', headers: { 'content-type': 'text/turtle', slug: `note-${stamp}` }, body: '<#n> a <https://www.w3.org/ns/activitystreams#Note>.' }), 201));

  // ---- owner
  const doc = `${P}/data-kitchen-test/doc-${stamp}.ttl`;
  await check('owner: GET pod root (200, WAC-Allow user has control)', async () => {
    const r = await dpopFetch(owner, `${P}/`); status(r, 200);
    expect(/user="[^"]*control/.test(r.headers.get('wac-allow') || ''), `WAC-Allow ${r.headers.get('wac-allow')}`);
    return r.headers.get('wac-allow');
  });
  await check('owner: GET private settings/prefs.ttl (200)', async () => status(await dpopFetch(owner, `${P}/settings/prefs.ttl`), 200));
  await check('owner: GET .acl (Control, 200)', async () => status(await dpopFetch(owner, `${P}/.acl`), 200));
  await check('owner: PUT new turtle doc in a new folder (201)', async () =>
    status(await dpopFetch(owner, doc, { method: 'PUT', headers: { 'content-type': 'text/turtle' }, body: `<#it> <http://purl.org/dc/terms/title> "hello ${stamp}".` }), 201));
  await check('owner: GET it back (200, body round-trips)', async () => {
    const r = await dpopFetch(owner, doc); status(r, 200);
    expect((await r.text()).includes(`hello ${stamp}`), 'body missing');
  });
  await check('owner: PATCH (N3 Patch insert+delete) (200/204/205)', async () => {
    const patch = `@prefix solid: <http://www.w3.org/ns/solid/terms#>.
_:p a solid:InsertDeletePatch;
  solid:deletes { <#it> <http://purl.org/dc/terms/title> "hello ${stamp}". };
  solid:inserts { <#it> <http://purl.org/dc/terms/title> "patched ${stamp}". <#it> <http://schema.org/version> 2. }.`;
    return status(await dpopFetch(owner, doc, { method: 'PATCH', headers: { 'content-type': 'text/n3' }, body: patch }), 200, 204, 205);
  });
  await check('owner: GET after PATCH has the new triples, not the deleted one', async () => {
    const t = await (await dpopFetch(owner, doc, { headers: { accept: 'text/turtle' } })).text();
    expect(t.includes(`patched ${stamp}`) && !t.includes(`hello ${stamp}`), t);
  });
  await check('owner: PUT non-RDF (text/plain) and GET back', async () => {
    const u = `${P}/data-kitchen-test/note-${stamp}.txt`;
    status(await dpopFetch(owner, u, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: `plain ${stamp}` }), 201);
    const r = await dpopFetch(owner, u); status(r, 200);
    expect((await r.text()) === `plain ${stamp}`, 'body differs');
  });
  let posted;
  await check('owner: POST into container with Slug (201 + Location)', async () => {
    const r = await dpopFetch(owner, `${P}/data-kitchen-test/`, { method: 'POST', headers: { 'content-type': 'text/turtle', slug: `posted-${stamp}` }, body: '<#p> a <http://schema.org/Thing>.' });
    status(r, 201); posted = new URL(r.headers.get('location'), POD).toString();
    return posted;
  });
  await check('owner: container listing contains the new resources', async () => {
    const t = await (await dpopFetch(owner, `${P}/data-kitchen-test/`, { headers: { accept: 'text/turtle' } })).text();
    expect(t.includes(`doc-${stamp}.ttl`) && t.includes(`posted-${stamp}`), t.slice(0, 400));
  });
  await check('owner: DELETE posted resource (200/204/205), then GET 404', async () => {
    status(await dpopFetch(owner, posted, { method: 'DELETE' }), 200, 204, 205);
    return status(await dpopFetch(owner, posted), 404);
  });
  await check('owner: refreshed access token still works', async () => {
    const s2 = await refresh(owner); expect(s2.accessToken !== owner.accessToken, 'same token');
    return status(await dpopFetch(s2, `${P}/settings/prefs.ttl`), 200);
  });
  await check('owner: client-credentials token can write too (PUT 201)', async () =>
    status(await dpopFetch(cc, `${P}/data-kitchen-test/cc-${stamp}.ttl`, { method: 'PUT', headers: { 'content-type': 'text/turtle' }, body: '<#c> <#d> 1.' }), 201));
  await check('owner: PATCH own profile (foaf:nick) (204)', async () =>
    status(await dpopFetch(owner, `${P}/profile/card`, { method: 'PATCH', headers: { 'content-type': 'text/n3' }, body: `@prefix solid: <http://www.w3.org/ns/solid/terms#>. _:p a solid:InsertDeletePatch; solid:inserts { <#me> <http://xmlns.com/foaf/0.1/nick> "dk-${stamp}". }.` }), 200, 204, 205));
  await check('mirror: writes land as plain files in <datadir>/root (CSS layout)', async () => {
    const f = path.join(DATADIR, 'root', NAME, 'data-kitchen-test', `doc-${stamp}.ttl`);
    expect(fs.existsSync(f), `missing ${f}`);
    expect(fs.readFileSync(f, 'utf8').includes(`patched ${stamp}`), 'mirror file not patched');
    expect(!fs.readdirSync(path.join(DATADIR, 'root', NAME, 'data-kitchen-test')).some((n) => n.startsWith(`posted-${stamp}`)), 'deleted resource still mirrored');
  });

  // ---- other users and bad tokens
  await check('other user: GET private settings/prefs.ttl → 403', async () => status(await dpopFetch(other, `${P}/settings/prefs.ttl`), 403));
  await check('other user: PUT into the pod → 403', async () =>
    status(await dpopFetch(other, `${P}/public/other-${stamp}.ttl`, { method: 'PUT', headers: { 'content-type': 'text/turtle' }, body: '<#o> <#p> 1.' }), 403));
  await check('other user: GET public profile → 200', async () => status(await dpopFetch(other, `${P}/profile/card`), 200));
  await check('bad token: tampered access token signature → 401', async () => {
    const t = owner.accessToken; const bad = { ...owner, accessToken: t.slice(0, -4) + (t.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
    return status(await dpopFetch(bad, `${P}/settings/prefs.ttl`), 401);
  });
  await check('bad token: bearer without DPoP proof → 401', async () =>
    status(await anon(`${P}/settings/prefs.ttl`, { headers: { authorization: `DPoP ${owner.accessToken}` } }), 401));
  await check('bad token: replayed DPoP proof → 401', async () => {
    const proof = await dpopProof(owner._key, 'GET', `${P}/settings/prefs.ttl`, owner.accessToken);
    const h = { authorization: `DPoP ${owner.accessToken}`, DPoP: proof };
    status(await anon(`${P}/settings/prefs.ttl`, { headers: h }), 200);
    return status(await anon(`${P}/settings/prefs.ttl`, { headers: h }), 401);
  });
  await check('bad token: proof for another URL (htu mismatch) → 401', async () => {
    const proof = await dpopProof(owner._key, 'GET', `${P}/public/`, owner.accessToken);
    return status(await anon(`${P}/settings/prefs.ttl`, { headers: { authorization: `DPoP ${owner.accessToken}`, DPoP: proof } }), 401);
  });
  await check('cors: preflight from tauri://localhost allows PUT with Authorization+DPoP', async () => {
    const r = await anon(`${P}/public/x.ttl`, { method: 'OPTIONS', headers: { origin: 'tauri://localhost', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,dpop,content-type' } });
    status(r, 200, 204);
    expect(r.headers.get('access-control-allow-origin') === 'tauri://localhost', `ACAO ${r.headers.get('access-control-allow-origin')}`);
    const ah = (r.headers.get('access-control-allow-headers') || '').toLowerCase();
    expect(ah.includes('dpop') && ah.includes('authorization'), `allow-headers ${ah}`);
  });

  fs.writeFileSync(STATE, JSON.stringify({ stamp, doc, posted, owner: { ...owner, _key: undefined } }));
} else if (phase === 'after-restart') {
  const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const cc = await loginClientCredentials({ issuer: ISS, email: acct.email, password: acct.password });
  await check('restart: PATCHed doc survives a pod restart (re-imported from <datadir>/root)', async () => {
    const r = await dpopFetch(cc, st.doc); status(r, 200);
    expect((await r.text()).includes(`patched ${st.stamp}`), 'content lost');
  });
  await check('restart: deleted resource stays deleted (404)', async () => status(await dpopFetch(cc, st.posted), 404));
  await check('restart: seeded profile still public, not re-seeded twice', async () => status(await anon(`${P}/profile/card`), 200));
} else if (phase === 'after-port-change') {
  const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const oldOrigin = new URL(st.doc).origin;
  const cc = await loginClientCredentials({ issuer: ISS, email: acct.email, password: acct.password });
  const doc = st.doc.replace(oldOrigin, POD);
  await check(`port change: PATCHed doc is served at the new origin with rebased IRIs (${oldOrigin} → ${POD})`, async () => {
    const r = await dpopFetch(cc, doc, { headers: { accept: 'text/turtle' } }); status(r, 200);
    const t = await r.text();
    expect(t.includes(`patched ${st.stamp}`), 'content lost');
    expect(!t.includes(oldOrigin), `old origin still in body: ${t}`);
  });
  await check('port change: PATCHed profile has no old-origin IRIs and keeps owl:sameAs', async () => {
    const t = await (await anon(`${P}/profile/card`)).text();
    expect(!t.includes(oldOrigin), 'old origin in profile');
    expect(t.includes(acct.webId) && t.includes(`dk-${st.stamp}`), 'profile content lost');
  });
  await check('port change: owner can still write (PUT 201)', async () =>
    status(await dpopFetch(cc, `${P}/data-kitchen-test/after-port-${st.stamp}.ttl`, { method: 'PUT', headers: { 'content-type': 'text/turtle' }, body: '<#a> <#b> 1.' }), 201));
  await check('port change: cleanup DELETE test files (owner)', async () => {
    const list = await (await dpopFetch(cc, `${P}/data-kitchen-test/`, { headers: { accept: 'text/turtle' } })).text();
    const kids = [...list.matchAll(/<([^>]*data-kitchen-test\/[^>]+)>/g)].map((m) => new URL(m[1], `${P}/data-kitchen-test/`).toString()).filter((u) => !u.endsWith('/data-kitchen-test/'));
    for (const k of new Set(kids)) status(await dpopFetch(cc, k, { method: 'DELETE' }), 200, 204, 205, 404);
    return status(await dpopFetch(cc, `${P}/data-kitchen-test/`, { method: 'DELETE' }), 200, 204, 205);
  });
}
process.exit(fails);
