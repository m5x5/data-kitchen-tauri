// A stand-in for Pod Archive's loopback server (pod-archive/DESIGN.md, "Dragging"), for tests only.
//   node stand-in.mjs [port]     default: a free one; also used from tests/archive.test.ts
// Control for tests: POST /_test with {accept, title, share: {path: [type, body]}, failPut}; GET /_test.
//   key: a hex key to prove itself with (default: none, like a program that is not Pod Archive)
//   keyFile: 'absent' | 'good' | 'other' | 'open' | 'link': what lies at $DK_E2E_ARCHIVE_KEY for the app
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

import { refusal } from './login-check.mjs'
import { SHARE, shareOf } from './share.mjs'
export { SHARE, shareOf }

const sha = (data) => createHash('sha256').update(data).digest('hex')
export const mac = (key, fields) => createHmac('sha256', Buffer.from(key, 'hex')).update(fields.join('\n')).digest('hex')

/** The key file of the test run; the real one is never touched. */
function layKey(how, key) {
  const file = process.env.DK_E2E_ARCHIVE_KEY
  if (!file) throw new Error('DK_E2E_ARCHIVE_KEY is not set')
  rmSync(file, { force: true })
  rmSync(`${file}.real`, { force: true })
  if (how === 'absent') return
  const at = how === 'link' ? `${file}.real` : file
  writeFileSync(at, how === 'other' ? randomBytes(32).toString('hex') : key, { mode: 0o600 })
  if (how === 'open') chmodSync(at, 0o644)
  if (how === 'link') symlinkSync(at, file)
}

/** The login server of this run, once the page has named it. */
let testProvider = null
const loggedInElsewhere = () => refusal((process.env.DK_LOGIN_STORAGE ?? '').split(':').filter(Boolean), { started: true, allowed: testProvider })

export function startStandIn(port = 0, canary = null) {
  const s = { state: 'waiting', autoAccept: false, title: 'my notes', share: {}, received: {}, calls: [], headers: [], finished: null, aborted: false, failPut: null, key: null, claimKey: null, forget: false, damaged: null, missing: [], rules: 'inherited', rulesUnknown: [], listed: null, slow: 0 }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const path = req.url
    const cors = {
      'access-control-allow-origin': req.headers.origin ?? '*',
      'access-control-allow-headers': 'content-type, x-source-etag, x-source-last-modified, x-acl, if-none-match',
      'access-control-allow-methods': 'GET, HEAD, PUT, POST, OPTIONS',
      'access-control-expose-headers': 'ETag, Last-Modified, Link, Content-Type, X-Archive-Name, X-Archive-Proof',
    }
    const send = (status, text = '', headers = {}) => { res.writeHead(status, { ...cors, ...headers }); res.end(req.method === 'HEAD' || status === 204 ? undefined : text) }
    if (req.method === 'OPTIONS') return send(204)
    if (path === '/_test') {
      if (req.method === 'POST') {
        const { keyFile, ...patch } = JSON.parse(body.toString())
        if (keyFile) {
          s.key = randomBytes(32).toString('hex')
          layKey(keyFile, s.key)
          if (keyFile === 'absent') s.key = null
        }
        Object.assign(s, patch)
      }
      return send(200, JSON.stringify({ ...s, key: undefined }), { 'content-type': 'application/json' })
    }
    // For run-real.sh: a drop on the real test build, and another key for this app. The keys stay in here.
    if (path === '/_login' && process.env.DK_REAL_FOLDER) {
      if (req.method === 'POST') testProvider = JSON.parse(body.toString()).provider
      return send(200, JSON.stringify({ refusal: loggedInElsewhere() }), { 'content-type': 'application/json' })
    }
    if (path === '/_real' && process.env.DK_REAL_FOLDER) {
      const no = loggedInElsewhere()
      if (no) return send(403, no)
      const r = await fetch(`http://127.0.0.1:${process.env.DK_REAL_PORT}/test/call`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-key': readFileSync(`${process.env.DK_REAL_FOLDER}/test-key`, 'utf8') }, body })
      return send(r.status, await r.text())
    }
    if (path === '/_key' && process.env.DK_REAL_FOLDER) {
      const right = JSON.parse(body.toString()).right
      writeFileSync(process.env.DK_REAL_KEY_COPY, right ? readFileSync(`${process.env.DK_REAL_FOLDER}/link-key`) : randomBytes(32).toString('hex'), { mode: 0o600 })
      return send(200, '{}')
    }
    // By hand: what the page has to say goes to the terminal at once (run-real.sh shows this file).
    if (path === '/_hand' && process.env.DK_HAND_LOG) {
      if (req.method === 'POST') appendFileSync(process.env.DK_HAND_LOG, `${body}\n`)
      return send(200, JSON.stringify({ seconds: Number(process.env.HAND_SECONDS) || 300, rehearse: process.env.DK_REAL_DRAGS ? 0 : process.env.HAND === 'rehearse-1' ? 1 : 2 }), { 'content-type': 'application/json' })
    }
    if (path === '/_canary') return send(200, JSON.stringify(await canary()), { 'content-type': 'application/json' })
    if (path === '/_checks.js' || path === '/_share.mjs') return send(200, readFileSync(new URL(path === '/_checks.js' ? './checks.js' : './share.mjs', import.meta.url)), { 'content-type': 'text/javascript' })
    s.calls.push(`${req.method} ${path}`)
    s.headers.push(Object.keys(req.headers))
    if (path === '/') return send(200, '{"app":"pod-archive","version":"stand-in"}')
    // Like the real server: 127.0.0.1 only, never by the name localhost.
    const port = String(server.address().port)
    if (req.headers.host !== `127.0.0.1:${port}`) return send(403, 'wrong host')
    const [plain, nonce] = path.split('?nonce=')
    if (path === '/hello' && s.key) return send(200, JSON.stringify({ proof: mac(s.key, ['pod-archive/1', 'hello', port, JSON.parse(body).nonce]) }), { 'content-type': 'application/json' })
    if (plain === '/offer/t' && nonce && s.key) {
      if (s.forget) return send(200, '{"state":"gone"}')
      return send(200, JSON.stringify({ state: s.state, proof: mac(s.claimKey ?? s.key, ['pod-archive/1', 'offer', port, 't', s.state, s.offered.url, nonce]) }))
    }
    if (plain === `/manifest/${SHARE}` && s.key) {
      if (s.slow) await new Promise((r) => setTimeout(r, s.slow))
      if (s.damaged) return send(500, JSON.stringify({ error: 'damaged', paths: s.damaged }), { 'content-type': 'application/json' })
      const base = `/out/${SHARE}/`
      const documents = s.listed ?? Object.entries(s.share).filter(([p]) => !p.endsWith('/')).map(([p, [, text]]) => ({ path: p.slice(base.length), size: Buffer.byteLength(text), sha256: sha(text) }))
      const list = JSON.stringify({ documents, missing: s.missing, rules: s.rules, rulesUnknown: s.rulesUnknown })
      return send(200, list, { 'content-type': 'application/json', 'x-archive-proof': mac(s.key, ['pod-archive/1', 'out', port, SHARE, sha(list), nonce]) })
    }
    if (path === '/offer') {
      s.offered = JSON.parse(body.toString())
      s.state = s.autoAccept ? 'accepted' : 'waiting'
      return send(201, '{"token":"t"}')
    }
    if (path === '/offer/t') return send(200, JSON.stringify({ state: s.state }))
    if (path === '/in/t/finish') {
      const { documents } = JSON.parse(body.toString())
      const ok = documents === Object.keys(s.received).length
      if (ok) s.finished = documents
      return send(ok ? 200 : 409, '{}')
    }
    if (path === '/in/t/abort') { s.aborted = true; s.received = {}; return send(200) }
    if (path.startsWith('/in/t/')) {
      if (s.state !== 'accepted') return send(403, 'not accepted yet')
      const name = path.slice(6)
      if (s.failPut && name.includes(s.failPut)) return send(507, 'disk full')
      s.received[name] = { body: body.toString(), type: req.headers['content-type'], acl: req.headers['x-acl'] === '1', etag: req.headers['x-source-etag'] }
      return send(201)
    }
    const hit = s.share[path]
    if (!hit) return send(404, 'not found')
    const headers = { 'content-type': hit[0], etag: '"x"', 'x-archive-name': encodeURIComponent(s.title) }
    if (s.share[path + '.acl']) headers.link = `<${path + '.acl'}>; rel="acl"`
    return send(hit[2] ?? 200, hit[1], headers)
  })
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${server.address().port}`
      resolve({ origin, s, root: `${origin}/out/${SHARE}/`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r) }) })
    })
  })
}

if (process.argv[1] === import.meta.filename) {
  // A second port that nobody may talk to, watched and blocked like the real 47800 (dragsim.m).
  let hits = 0
  const canary = createServer((_, res) => { hits++; res.writeHead(200, { 'access-control-allow-origin': '*' }); res.end('reached') })
  await new Promise((r) => canary.listen(0, '127.0.0.1', r))
  const port = canary.address().port
  const a = await startStandIn(Number(process.argv[2] ?? 0), async () => {
    const before = hits
    await fetch(`http://127.0.0.1:${port}/`)
    return { port, works: hits === before + 1, others: before - own++ }
  })
  let own = 0
  console.log(new URL(a.origin).port, port)
}
