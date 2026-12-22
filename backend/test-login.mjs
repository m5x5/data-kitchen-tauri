#!/usr/bin/env node
// test-login.mjs — scripted Solid-OIDC logins against the local TEST IdP (Community Solid Server 7),
// no browser. Produces DPoP-bound access tokens and can make DPoP-signed requests with them.
//
// CLI:
//   NODE_EXTRA_CA_CERTS=tls/ca.pem node test-login.mjs --issuer https://localhost:<port>/ \
//       --account <datadir>/test-account.json [--mode code|client-credentials|both]
//       [--redirect http://localhost:5199/callback] [--get <url>] [--json]
//   Prints a summary (never the password); with --json prints the token set (access token, id token,
//   DPoP private JWK) as JSON on stdout for other test tools.
//
// Library (import { … } from './test-login.mjs'):
//   discover(issuer)                       → OIDC discovery document
//   registerClient(disc, redirectUri)      → dynamic client registration (public client, PKCE)
//   loginAuthorizationCode({issuer, email, password, redirectUri})
//        → the full authorization-code + PKCE + DPoP flow an app does, with the browser part
//          (password login, WebID pick, consent) driven through CSS's JSON account API (/.account/)
//   loginClientCredentials({issuer, email, password})
//        → creates client credentials for the account's WebID and exchanges them for a DPoP token
//   dpopFetch(session, url, init)          → fetch with Authorization: DPoP <token> + a fresh DPoP proof
//   refresh(session)                       → refresh_token grant (code flow only)
import crypto from 'node:crypto';
import fs from 'node:fs';

const subtle = crypto.webcrypto.subtle;
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const enc = (o) => b64u(Buffer.from(JSON.stringify(o)));

// ---------------------------------------------------------------- DPoP
export async function newDpopKey() {
  const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = await subtle.exportKey('jwk', kp.publicKey);
  const priv = await subtle.exportKey('jwk', kp.privateKey);
  return { privateKey: kp.privateKey, publicJwk: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, privateJwk: priv };
}
export async function importDpopKey(privateJwk) {
  const privateKey = await subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const { kty, crv, x, y } = privateJwk;
  return { privateKey, publicJwk: { kty, crv, x, y }, privateJwk };
}
export async function dpopProof(key, method, url, accessToken, nonce) {
  const u = new URL(url); u.hash = ''; u.search = '';
  const payload = { htu: u.toString(), htm: method.toUpperCase(), jti: crypto.randomUUID(), iat: Math.floor(Date.now() / 1000) };
  if (accessToken) payload.ath = b64u(crypto.createHash('sha256').update(accessToken).digest());
  if (nonce) payload.nonce = nonce;
  const input = `${enc({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk })}.${enc(payload)}`;
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, Buffer.from(input));
  return `${input}.${b64u(sig)}`;
}
export function decodeJwt(t) {
  const [h, p] = t.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
}

// ---------------------------------------------------------------- tiny cookie jar + fetch
class Jar {
  constructor() { this.c = new Map(); }
  store(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(';'); const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      if (/expires=Thu, 01 Jan 1970/i.test(sc) || value === '') this.c.delete(name); else this.c.set(name, value);
    }
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
}
async function jfetch(jar, url, init = {}) {
  const headers = { accept: 'application/json', ...(init.headers || {}) };
  if (jar && jar.c.size) headers.cookie = jar.header();
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(init.json); }
  const res = await fetch(url, { ...init, headers, redirect: 'manual' });
  jar?.store(res);
  return res;
}
async function ok(res, what) {
  if (res.status >= 400) throw new Error(`${what}: HTTP ${res.status} ${await res.text()}`);
  return res;
}

// ---------------------------------------------------------------- OIDC basics
export async function discover(issuer) {
  const res = await ok(await fetch(new URL('.well-known/openid-configuration', issuer)), 'discovery');
  const d = await res.json();
  if (d.issuer !== issuer) throw new Error(`discovery issuer ${d.issuer} != ${issuer}`);
  return d;
}
export async function registerClient(disc, redirectUri, name = 'Data Kitchen (test)') {
  const res = await ok(await fetch(disc.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name, application_type: 'web', redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'none', id_token_signed_response_alg: 'ES256', scope: 'openid webid offline_access',
    }),
  }), 'dynamic client registration');
  return res.json();
}
async function accountLogin(issuer, email, password, jar) {
  const idx = await (await ok(await jfetch(jar, new URL('.account/', issuer)), 'account index')).json();
  const res = await ok(await jfetch(jar, idx.controls.password.login, { method: 'POST', json: { email, password } }), 'password login');
  const { authorization } = await res.json();
  const ctl = await (await ok(await jfetch(jar, new URL('.account/', issuer), { headers: { authorization: `CSS-Account-Token ${authorization}` } }), 'account controls')).json();
  return { authorization, controls: ctl.controls };
}
async function accountWebIds(issuer, acct) {
  const r = await (await ok(await jfetch(null, acct.controls.account.webId, { headers: { authorization: `CSS-Account-Token ${acct.authorization}` } }), 'webid list')).json();
  return Object.keys(r.webIdLinks || {});
}

// ---------------------------------------------------------------- authorization code + PKCE + DPoP
export async function loginAuthorizationCode({ issuer, email, password, redirectUri = 'http://localhost:5199/callback', log = () => {} }) {
  const disc = await discover(issuer);
  const client = await registerClient(disc, redirectUri);
  log(`registered client ${client.client_id} for ${redirectUri}`);
  const verifier = b64u(crypto.randomBytes(32));
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const state = b64u(crypto.randomBytes(16));
  const auth = new URL(disc.authorization_endpoint);
  Object.entries({
    client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code', scope: 'openid webid offline_access',
    code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'consent',
  }).forEach(([k, v]) => auth.searchParams.set(k, v));

  const jar = new Jar();
  const acct = await accountLogin(issuer, email, password, jar); // sets the css-account cookie
  const [webId] = await accountWebIds(issuer, acct);
  if (!webId) throw new Error('test account has no WebID');

  // Walk the redirect chain like a browser; answer each CSS interaction prompt through the JSON API.
  let url = auth.toString(); let code;
  for (let step = 0; step < 20 && !code; step++) {
    if (url.startsWith(redirectUri)) {
      const u = new URL(url);
      if (u.searchParams.get('error')) throw new Error(`authorization error: ${u.searchParams.get('error')} ${u.searchParams.get('error_description')}`);
      if (u.searchParams.get('state') !== state) throw new Error('state mismatch');
      code = u.searchParams.get('code'); break;
    }
    const res = await jfetch(jar, url, { headers: { accept: 'text/html' } });
    if (res.status >= 300 && res.status < 400) { url = new URL(res.headers.get('location'), url).toString(); continue; }
    // Landed on an interaction page (/.account/…): ask the API what it wants.
    const ctl = (await (await ok(await jfetch(jar, new URL('.account/', issuer)), 'interaction controls')).json()).controls;
    if (!ctl.oidc) throw new Error(`no OIDC interaction at ${url} (HTTP ${res.status})`);
    const prompt = await (await ok(await jfetch(jar, ctl.oidc.prompt), 'prompt')).json();
    log(`interaction prompt: ${prompt.prompt}`);
    let next;
    if (prompt.prompt === 'account' || prompt.prompt === 'login') {
      next = await jfetch(jar, ctl.oidc.webId, { method: 'POST', json: { webId, remember: false } });
    } else if (prompt.prompt === 'consent') {
      next = await jfetch(jar, ctl.oidc.consent, { method: 'POST', json: { remember: true } }); // remember=true keeps offline_access → refresh token
    } else throw new Error(`unexpected prompt ${JSON.stringify(prompt)}`);
    const body = await (await ok(next, `prompt ${prompt.prompt}`)).json();
    url = new URL(body.location, url).toString();
  }
  if (!code) throw new Error('no authorization code');
  log('got authorization code');

  const key = await newDpopKey();
  const tokRes = await fetch(disc.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', DPoP: await dpopProof(key, 'POST', disc.token_endpoint) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: client.client_id, code_verifier: verifier }),
  });
  const tok = await (await ok(tokRes, 'token (authorization_code)')).json();
  return finish({ flow: 'authorization_code', issuer, disc, client, key, tok, webId });
}

// ---------------------------------------------------------------- client credentials (CSS extension)
export async function loginClientCredentials({ issuer, email, password, log = () => {} }) {
  const disc = await discover(issuer);
  const acct = await accountLogin(issuer, email, password, null);
  const [webId] = await accountWebIds(issuer, acct);
  const cc = await (await ok(await jfetch(null, acct.controls.account.clientCredentials, {
    method: 'POST', headers: { authorization: `CSS-Account-Token ${acct.authorization}` },
    json: { name: `dk-test-${Date.now()}`, webId },
  }), 'create client credentials')).json();
  log(`client credentials ${cc.id} for ${webId}`);
  const key = await newDpopKey();
  const tokRes = await fetch(disc.token_endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(cc.id)}:${encodeURIComponent(cc.secret)}`).toString('base64')}`,
      DPoP: await dpopProof(key, 'POST', disc.token_endpoint),
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'webid' }),
  });
  const tok = await (await ok(tokRes, 'token (client_credentials)')).json();
  return finish({ flow: 'client_credentials', issuer, disc, client: { client_id: cc.id }, key, tok, webId });
}

function finish({ flow, issuer, disc, client, key, tok, webId }) {
  if (tok.token_type !== 'DPoP') throw new Error(`expected a DPoP token, got ${tok.token_type}`);
  const at = decodeJwt(tok.access_token).payload;
  if (!at.cnf?.jkt) throw new Error('access token is not DPoP-bound (no cnf.jkt)');
  return {
    flow, issuer, webId: at.webid ?? webId, clientId: client.client_id, tokenEndpoint: disc.token_endpoint,
    accessToken: tok.access_token, idToken: tok.id_token, refreshToken: tok.refresh_token, expiresIn: tok.expires_in,
    claims: at, dpopPrivateJwk: key.privateJwk, _key: key,
  };
}

export async function refresh(session) {
  const key = session._key ?? await importDpopKey(session.dpopPrivateJwk);
  const res = await fetch(session.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', DPoP: await dpopProof(key, 'POST', session.tokenEndpoint) },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId }),
  });
  const tok = await (await ok(res, 'token (refresh_token)')).json();
  return { ...session, accessToken: tok.access_token, refreshToken: tok.refresh_token ?? session.refreshToken, claims: decodeJwt(tok.access_token).payload };
}

export async function dpopFetch(session, url, init = {}) {
  const key = session._key ?? (session._key = await importDpopKey(session.dpopPrivateJwk));
  const method = (init.method || 'GET').toUpperCase();
  const headers = { ...(init.headers || {}), authorization: `DPoP ${session.accessToken}`, DPoP: await dpopProof(key, method, url, session.accessToken) };
  return fetch(url, { ...init, method, headers, redirect: 'manual' });
}

// ---------------------------------------------------------------- CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const issuer = opt('issuer');
  const account = opt('account');
  if (!issuer || !account) { console.error('usage: node test-login.mjs --issuer <url> --account <test-account.json> [--mode code|client-credentials|both] [--redirect <uri>] [--get <url>] [--json]'); process.exit(2); }
  const { email, password } = JSON.parse(fs.readFileSync(account, 'utf8'));
  const mode = opt('mode', 'both');
  const json = args.includes('--json');
  const log = json ? () => {} : (m) => console.log(`  ${m}`);
  const sessions = [];
  try {
    if (!json) console.log(`discovery: ${(await discover(issuer)).issuer}`);
    if (mode === 'code' || mode === 'both') sessions.push(await loginAuthorizationCode({ issuer, email, password, redirectUri: opt('redirect', 'http://localhost:5199/callback'), log }));
    if (mode === 'client-credentials' || mode === 'both') sessions.push(await loginClientCredentials({ issuer, email, password, log }));
    for (const s of sessions) {
      if (!json) console.log(`${s.flow}: DPoP token for ${s.webId} (iss ${s.claims.iss}, aud ${JSON.stringify(s.claims.aud)}, jkt ${s.claims.cnf.jkt.slice(0, 8)}…, expires in ${s.expiresIn}s${s.refreshToken ? ', refresh token' : ''})`);
      const get = opt('get');
      if (get) { const r = await dpopFetch(s, get); if (!json) console.log(`  GET ${get} → ${r.status}`); }
    }
    if (json) console.log(JSON.stringify(sessions.map(({ _key, ...s }) => s), null, 2));
  } catch (e) { console.error(`test-login: FAILED: ${e.message}`); process.exit(1); }
}
