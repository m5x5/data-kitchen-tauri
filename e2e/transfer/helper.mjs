// Independent checker for 82-transfer-interrupted: makes test folders and looks at both servers with
// logins of its own, never through the app. Started by e2e/transfer/run.sh as
//   node helper.mjs <port> <app origin> <embedded pod url>          (127.0.0.1 only, test accounts only)
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import tls from 'node:tls'
import { dpopFetch, loginClientCredentials } from '../../backend/test-login.mjs'
import { containedResources, parse, rebaseQuads } from '../../../zeroth-pod/src/rdf.ts'
import { canonicalNQuads } from '../../../zeroth-pod/src/canonical.ts'

const [port, origin, POD] = process.argv.slice(2)
const RUN = join(process.env.OUT, 'run')
const account = JSON.parse(readFileSync(join(RUN, 'idp/test-account.json')))
const { issuer, caFile } = JSON.parse(readFileSync(join(RUN, 'idp.json')))
tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(caFile, 'utf8')])
const TEST = account.webId, OTHER = account.other.webId, CSS = `${issuer}other/`
const disk = (name) => join(RUN, 'app/pod/root/me/tri', name)

const why = (e) => [e.message, e.cause?.code ?? e.cause?.message].filter(Boolean).join(': ')
/** Every second attempt, of any kind. It is part of each answer, so that a fault that went away is still seen. */
let retries = 0
/** Once more after a failed connection: idle connections are closed while this process is busy comparing. Never for a write, never because of an answer. */
const twice = async (what, f) => { try { return await f() } catch (e) { retries++; console.log('AGAIN', what, why(e)); return f() } }
const sessions = new Map()
async function as(who, url, init) {
  let s = sessions.get(who)
  if (!s || Date.now() - s.at > 240_000) {
    const a = who === TEST ? account : account.other
    s = { at: Date.now(), login: twice(`login ${who}`, () => loginClientCredentials({ issuer, email: a.email, password: a.password })) }
    sessions.set(who, s)
    s.login.catch(() => sessions.delete(who)) // a failed login is not kept for the next requests
  }
  const login = await s.login, ask = () => dpopFetch(login, url, init)
  return ['GET', 'HEAD'].includes(init?.method ?? 'GET') ? twice(url, ask) : ask()
}
const owner = (url) => (url.startsWith(POD) ? TEST : OTHER)
const get = (url, init) => as(owner(url), url, init)
const put = async (url, body, type = 'text/plain') => { const r = await get(url, { method: 'PUT', headers: { 'content-type': type }, body }); if (!r.ok) throw new Error(`PUT ${url} ${r.status} ${await r.text()}`) }
const del = async (url) => { const r = await get(url, { method: 'DELETE' }); if (!r.ok) throw new Error(`DELETE ${url} ${r.status}`) }
const each = async (list, f, n = 12) => { const it = list[Symbol.iterator](); await Promise.all(Array.from({ length: n }, async () => { for (let x = it.next(); !x.done; x = it.next()) await f(x.value) })) }

/** One body, with the byte count: a body that breaks off says what arrived. */
async function readOnce(url) {
  let r, n = 0
  const parts = []
  try {
    r = await get(url, { headers: { accept: '*/*' } })
    for await (const c of r.body ?? []) { parts.push(c); n += c.length }
    return { status: r.status, body: Buffer.concat(parts).toString('utf8') }
  } catch (e) { return { status: r?.status, broken: `${why(e)}: status ${r?.status}, content-length ${r?.headers.get('content-length') ?? 'not given'}, ${n} bytes received` } }
}
let again = Promise.resolve()
/**
 * Reads a file; if the body breaks off, logs it and reads the same URL again, one at a time.
 * Compare only after ALL reads: comparing large Turtle keeps this process busy for seconds, and a download that
 * nobody reads in the meantime times out.
 */
async function read(url) {
  const first = await readOnce(url)
  if (!first.broken) return first
  retries++
  console.log('BROKEN OFF', url, first.broken)
  const second = await (again = again.then(() => readOnce(url)))
  console.log('  read again', url, second.broken ?? `complete: status ${second.status}, ${Buffer.byteLength(second.body)} bytes`)
  return second
}

/** name → path → { body, type, rule }. What must be in the folder. */
const made = {}
const rules = (url, open) => `@prefix acl: <http://www.w3.org/ns/auth/acl#>.
<#o> a acl:Authorization; acl:agent <${TEST}>; acl:accessTo <${url}>; ${url.endsWith('/') ? `acl:default <${url}>;` : ''} acl:mode acl:Read, acl:Write, acl:Control.
${open ? `<#p> a acl:Authorization; acl:agentClass <http://xmlns.com/foaf/0.1/Agent>; acl:accessTo <${url}>; ${url.endsWith('/') ? `acl:default <${url}>;` : ''} acl:mode acl:Read.` : ''}`
const ttl = (title, i) => `<#it> <http://purl.org/dc/terms/title> "${title}"; <http://purl.org/dc/terms/relation> <f${i}.txt>; <http://purl.org/dc/terms/creator> <${TEST}>.`

/** Turtle of about `bytes` bytes: one subject per line, so a cut in the middle leaves a file that does not parse. */
const bigTtl = (title, bytes) => Array.from({ length: Math.max(1, Math.round(bytes / 90)) }, (_, j) => `<#s${j}> <http://purl.org/dc/terms/title> "${title} line ${j}"; <http://purl.org/dc/terms/relation> <#s${j + 1}>.`).join('\n') + '\n'

/** Written as files, before the embedded pod starts again and reads them. A public folder, private folders in it, public files. */
function make(name, n) {
  const files = new Map(), acl = new Map()
  for (let i = 0; i < n; i++) {
    const d = `d${i % 20}/${i % 3 ? `s${i % 3}/` : ''}`
    if (i % 10 === 9) files.set(`${d}t${i}.ttl`, { body: ttl(`doc ${i}`, i), type: 'text/turtle' })
    else files.set(`${d}f${i}.txt`, { body: `file ${i} of ${name}\n`.repeat(1 + (i % 40)), type: 'text/plain' })
    if (i % 61 === 7) acl.set([...files.keys()].at(-1), 'open')
  }
  acl.set('d3/', 'open'); acl.set('d3/s1/', 'closed'); acl.set('d8/s2/', 'closed')
  for (const [p, f] of files) { const at = join(disk(name), p); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, f.body) }
  for (const [p, r] of acl) writeFileSync(join(disk(name), `${p}.acl`), rules(`${POD}tri/${name}/${p}`, r === 'open'))
  made[name] = { files, acl }
  return { files: files.size, rules: acl.size }
}
/** What a stranger gets: the nearest rule decides. */
function stranger(m, path) {
  for (let p = path; p; p = p.slice(0, p.slice(0, -1).lastIndexOf('/') + 1)) if (m.acl.has(p)) return m.acl.get(p) === 'open' ? 200 : 401
  return 401
}
async function walk(root) {
  const out = []
  const visit = async (u) => {
    const r = await get(u, { headers: { accept: 'text/turtle' } })
    if (r.status === 404) return
    if (!r.ok) throw new Error(`${u} ${r.status}`)
    const l = containedResources(await r.text(), u, 'text/turtle')
    out.push(...l)
    for (const x of l) if (x.endsWith('/')) await visit(x)
  }
  await visit(root)
  return out.map((u) => decodeURIComponent(u.slice(root.length)))
}

/**
 * done: "partial" (every file is safe on at least one side, and nothing is broken), "copied", "moved" or "synced".
 * Problems come back as a list of sentences.
 */
async function verify({ name, dst, done }) {
  const m = made[name], src = `${POD}tri/${name}/`, to = CSS + dst, sync = done.startsWith('sync')
  const bad = [], n = { src: 0, dst: 0, files: m.files.size }
  const canon = async (text, base, map) => canonicalNQuads(rebaseQuads(parse(text, base, 'text/turtle'), map))
  const got = new Map()
  const before = retries
  await each([...m.files.keys()], async (p) => {
    await Promise.all([src + p, to + p].map(async (url) => {
      const r = await read(url)
      if (r.status === 200 && !r.broken) { const s = await twice(url, () => fetch(url, { headers: { accept: '*/*' } })); r.anon = s.status; await s.body?.cancel() }
      got.set(url, r)
    }))
  })
  await each(m.files, async ([p, f]) => {
    await new Promise(setImmediate) // see closed connections between two files
    const look = async (url, isCopy) => {
      const { status, body, broken, anon } = got.get(url)
      got.delete(url)
      if (broken) return `cannot be read (${broken})`
      if (status === 404) return 'gone'
      if (status !== 200) return `answers ${status}`
      const same = f.type === 'text/turtle'
        ? (await canon(body, url, []).catch(() => 'does not parse')) === (await canon(f.body, src + p, isCopy ? [[src, to], ...(sync ? [] : [[TEST, OTHER]])] : []))
        : body === f.body
      if (!same) return 'is different'
      const want = isCopy && sync ? 401 : stranger(m, p)
      if (anon !== want) bad.push(`${url}: strangers get ${anon}, not ${want}`)
      return 'same'
    }
    const [a, b] = await Promise.all([look(src + p, false), look(to + p, true)])
    if (a === 'same') n.src++; if (b === 'same') n.dst++
    if (a !== 'same' && b !== 'same') bad.push(`LOST ${p}: original ${a}, copy ${b}`)
    if (!['same', 'gone'].includes(a)) bad.push(`original ${p} ${a}`)
    if (!['same', 'gone'].includes(b)) bad.push(`copy ${p} ${b}`)
    if (done !== 'partial' && done !== 'syncing' && b !== 'same') bad.push(`copy ${p} ${b}, but it should be complete`)
    if (['copied', 'synced'].includes(done) && a !== 'same') bad.push(`original ${p} ${a}, but nothing was to be removed`)
    if (done === 'moved' && a !== 'gone') bad.push(`original ${p} is still there`)
  })
  for (const root of [src, to]) for (const p of await walk(root)) if (!p.endsWith('/') && !m.files.has(p)) bad.push(`unexpected file ${root}${p}`)
  return { ...n, ...(retries > before ? { retried: retries - before } : {}), bad: bad.length, first: bad.slice(0, 6) }
}

const actions = {
  make: ({ name, n }) => make(name, n),
  verify,
  /** The second account may do everything in this folder, so that a wrong login would work and be seen. */
  share: ({ dst }) => put(`${CSS + dst}.acl`, `@prefix acl: <http://www.w3.org/ns/auth/acl#>. <#o> a acl:Authorization; acl:agent <${OTHER}>, <${TEST}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`, 'text/turtle'),
  /** A folder where the file should go: this server refuses the file. */
  block: ({ dst, path }) => put(`${CSS + dst + path}/in-the-way`, ''),
  unblock: async ({ dst, path }) => { await del(`${CSS + dst + path}/in-the-way`); await del(`${CSS + dst + path}/`) },
  async edit({ name, dst, change, remove }) {
    const m = made[name], src = `${POD}tri/${name}/`, all = [...m.files.keys()], step = Math.floor(all.length / (change + remove))
    const picked = Array.from({ length: change + remove }, (_, i) => all[i * step + (i % 3 || step < 10 ? 5 : 9)]) // text and Turtle
    for (const [i, p] of picked.entries()) {
      const f = m.files.get(p), here = i % 2 === 0
      if (i >= change) { await del((here ? src : CSS + dst) + p); m.files.delete(p); continue }
      const body = f.type === 'text/turtle' ? ttl(`edited ${i}`, i) : `edited ${i}\n`
      await put((here ? src : CSS + dst) + p, body, f.type)
      m.files.set(p, { ...f, body })
    }
    return { types: picked.map((p) => p.split('.').pop()).join(' ') }
  },
  /** Edits `n` originals that are already in the target. */
  async editCopied({ name, dst, n }) {
    const m = made[name], picked = []
    for (const [p, f] of m.files) {
      if (picked.length === n) break
      if (f.type !== 'text/plain' || !(await get(CSS + dst + p, { method: 'HEAD' })).ok) continue
      const body = `edited after the cancel ${p}\n`
      await put(`${POD}tri/${name}/${p}`, body)
      m.files.set(p, { ...f, body }); picked.push(p)
    }
    if (picked.length !== n) throw new Error(`only ${picked.length} were copied`)
    return picked.length
  },
  /** Large files (83–87: a quit is more likely to cut a running write): `n` text files of about `mb` MB each. */
  makeBig({ name, n, mb }) {
    const files = new Map()
    for (let i = 0; i < n; i++) {
      const size = mb * (1 + (i % 3)) * 1048576
      if (i % 2) files.set(`b${i % 4}/big${i}.ttl`, { body: bigTtl(`${name} ${i}`, size / 4), type: 'text/turtle' })
      else files.set(`b${i % 4}/big${i}.txt`, { body: `${name} ${i} `.padEnd(64, '.').concat('\n').repeat(Math.round(size / 65)), type: 'text/plain' })
    }
    for (const [p, f] of files) { const at = join(disk(name), p); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, f.body) }
    made[name] = { files, acl: new Map() }
    return { files: n, bytes: [...files.values()].reduce((a, f) => a + f.body.length, 0) }
  },
  /** Replaces `n` originals that are already synced with large new versions, on the pod side. */
  async editBig({ name, n, mb }) {
    const m = made[name], picked = [...m.files.keys()].slice(0, n) // text and Turtle alternate
    for (const [i, p] of picked.entries()) {
      const f = m.files.get(p), turtle = f.type === 'text/turtle'
      const body = turtle ? bigTtl(`edited ${name} ${i}`, (mb * 1048576) / 4) : `edited ${name} ${i} `.padEnd(64, '#').concat('\n').repeat(Math.round((mb * 1048576) / 65))
      await put(`${POD}tri/${name}/${p}`, body, f.type)
      m.files.set(p, { ...m.files.get(p), body })
    }
    return picked.length
  },
  /** Size of each copy that is not the same as its original: [path, bytes on the target, bytes of the original]. */
  async cut({ name, dst }) {
    const out = [], got = new Map()
    await each([...made[name].files.keys()], async (p) => { got.set(p, await read(CSS + dst + p)) }) // all reads first, see read()
    const canon = async (t, base, map) => canonicalNQuads(rebaseQuads(parse(t, base, 'text/turtle'), map))
    for (const [p, f] of made[name].files) {
      const { status, body: b, broken } = got.get(p)
      if (broken) throw new Error(`${p}: ${broken}`)
      if (status === 404) continue
      let same = b === f.body
      if (!same && f.type === 'text/turtle') { try { same = (await canon(b, CSS + dst + p, [])) === (await canon(f.body, `${POD}tri/${name}/${p}`, [[`${POD}tri/${name}/`, CSS + dst]])) } catch { same = false } }
      if (!same) out.push([p, b.length, f.body.length])
    }
    return out
  },
  /** One value for the versions of all files on both sides: the same value means nothing was written. */
  async versions({ name, dst }) {
    const out = []
    await each([`${POD}tri/${name}/`, CSS + dst].flatMap((r) => [...made[name].files.keys()].map((p) => r + p)), async (u) => { const r = await get(u, { method: 'HEAD', headers: { accept: '*/*' } }); out.push(`${u} ${r.status} ${r.headers.get('etag')}`) })
    return createHash('sha256').update(out.sort().join()).digest('hex')
  },
}
createServer(async (q, a) => {
  a.setHeader('access-control-allow-origin', origin)
  a.setHeader('access-control-allow-headers', 'content-type')
  if (q.method === 'OPTIONS' || q.headers.origin !== origin) return a.writeHead(q.method === 'OPTIONS' ? 204 : 403).end()
  let body = ''
  for await (const c of q) body += c
  const t = Date.now(), name = q.url.slice(1), before = retries
  const again = () => (retries > before ? { retries: retries - before } : {})
  try {
    const r = await actions[name](JSON.parse(body))
    console.log(name, body, Date.now() - t, 'ms', JSON.stringify(r ?? null))
    a.end(JSON.stringify({ ok: r ?? null, ...again() }))
  } catch (e) { console.log(name, body, 'FAILED', e.stack); a.end(JSON.stringify({ error: why(e), ...again() })) }
}).listen(Number(port), '127.0.0.1', () => console.log('ready', existsSync(RUN)))
