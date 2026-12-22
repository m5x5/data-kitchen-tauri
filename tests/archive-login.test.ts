// Runs against the real Pod Archive Test must stop when it is logged in to another pod. No window opens here,
// and the real web storage is not touched: every login is a made-up entry in a temporary folder.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript
import { logins, refusal } from '../e2e/archive/login-check.mjs'

const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
const ROOT = join(import.meta.dirname, '..')
const REAL = 'https://pod.example:3102/', TOKEN = 'made-up-token'
let tmp: string, store: string
const stops: (() => unknown)[] = []
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'dk-login-')); store = join(tmp, 'storage') })
afterEach(async () => { for (const s of stops.splice(0)) await s(); rmSync(tmp, { recursive: true }) })

/** The same places and types as in WebKit's folder. */
function put(entries: Record<string, string>, keepOpen = false) {
  const at = join(store, 'WebsiteData/Default/aa/aa/LocalStorage')
  mkdirSync(at, { recursive: true })
  const db = new DatabaseSync(join(at, 'localstorage.sqlite3'))
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)')
  for (const [k, v] of Object.entries(entries)) db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run(k, Buffer.from(v, 'utf16le'))
  if (keepOpen) stops.push(() => db.close())
  else db.close()
  return at
}
const leftovers = { address: REAL, [`issuerConfig:${REAL}`]: '{}', 'solidClientAuthn:currentUrl': 'http://localhost:47812/' }

it('knows a login from what is left after logging out', () => {
  expect(logins(store)).toEqual([])
  expect(refusal([store], { started: true })).toContain('not certain')
  put(leftovers)
  expect(logins(store, true)).toEqual([])
  put({ login: REAL, 'solidClientAuthenticationUser:x': TOKEN }, true) // still in the write-ahead log
  expect(logins(store)).toEqual(['https://pod.example:3102'])
  expect(refusal([store])).toContain('https://pod.example:3102')
  expect(refusal([store])).not.toContain(TOKEN)
  expect(refusal([store], { allowed: 'https://localhost:5555/' })).toContain('not the test pod')
  expect(refusal([store], { allowed: REAL })).toBeNull()
})

it('counts everything it cannot read as a login', () => {
  const at = put({ 'solidClientAuthenticationUser:x': TOKEN })
  expect(refusal([store])).toContain('a server that is not named')
  put({ login: 'nonsense' })
  expect(refusal([store])).toContain('cannot be read')
  writeFileSync(join(at, 'other.db'), 'x')
  expect(refusal([store])).toContain('not certain')
  rmSync(at, { recursive: true }); mkdirSync(at)
  writeFileSync(join(at, 'localstorage.sqlite3'), 'not a database, but long enough to look at'.repeat(20))
  expect(refusal([store])).toContain('not certain')
  expect(refusal([])).toContain('not certain')
})

it.each([{}, { HAND: '1' }, { COPIES: '1' }, { WRONG_KEY: '1' }])('run-real.sh %o stops before it opens anything', (mode) => {
  put({ ...leftovers, login: REAL, 'solidClientAuthenticationUser:x': TOKEN })
  // An empty folder with the right name, and an "open" that would tell.
  const app = join(tmp, 'Pod Archive Test.app'), bin = join(tmp, 'bin')
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true }); mkdirSync(bin)
  writeFileSync(join(bin, 'open'), `#!/bin/bash\ntouch "${tmp}/opened"\nexit 1\n`, { mode: 0o755 })
  writeFileSync(join(bin, 'lsof'), '#!/bin/bash\nexit 1\n', { mode: 0o755 }) // all ports free
  const run = (extra: object) => spawnSync(join(ROOT, 'e2e/archive/run-real.sh'), [app], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OUT: join(tmp, 'out'), HOME: join(tmp, 'home'), ...mode, ...extra } })
  const r = run({ LOGIN_STORAGE: store })
  expect(r.status).toBe(4)
  expect(r.stderr).toContain('STOP  Pod Archive Test is logged in to https://pod.example:3102. That is not the test pod.')
  expect(r.stdout + r.stderr).not.toContain(TOKEN)
  expect(existsSync(join(tmp, 'opened')) || existsSync(join(tmp, 'out'))).toBe(false)
  // The other way round: without the login it gets as far as opening the app.
  run({})
  expect(existsSync(join(tmp, 'opened'))).toBe(true)
})

/** checks.js as the window loads it, with a fake Pod Archive behind the test server. */
async function page() {
  const calls: string[] = []
  const archive: Server = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    calls.push(JSON.parse(body).command)
    res.end('[]')
  })
  await new Promise<void>((r) => archive.listen(0, '127.0.0.1', r))
  stops.push(() => new Promise((r) => { archive.closeAllConnections(); archive.close(r) }))
  writeFileSync(join(tmp, 'test-key'), 'k'); writeFileSync(join(tmp, 'hand.txt'), '')
  const p = spawn(process.execPath, [join(ROOT, 'e2e/archive/stand-in.mjs')], { env: { ...process.env, DK_REAL_PORT: String((archive.address() as { port: number }).port), DK_REAL_FOLDER: tmp, DK_LOGIN_STORAGE: store, DK_HAND_LOG: join(tmp, 'hand.txt'), DK_REAL_DRAGS: '1', HAND_SECONDS: '20' } })
  stops.push(() => p.kill())
  const port = await new Promise<string>((r) => p.stdout.once('data', (d) => r(String(d).split(' ')[0])))
  const at = `http://127.0.0.1:${port}`
  Object.assign(globalThis, { window: { dk: {}, addEventListener() {} }, document: { querySelectorAll: () => [] } })
  stops.push(() => { for (const n of ['window', 'document']) delete (globalThis as Record<string, unknown>)[n] })
  const code = readFileSync(join(ROOT, 'e2e/archive/checks.js'), 'utf8').replace("import { SHARE, shareOf } from './_share.mjs'", "const SHARE = '', shareOf = null").replaceAll('import.meta.url', JSON.stringify(`${at}/_checks.js`))
  const C = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`${code}\n// ${port}`).toString('base64')}`)
  return { C, calls, at, said: () => readFileSync(join(tmp, 'hand.txt'), 'utf8') }
}

it('the page stops before the first drag', async () => {
  put({ ...leftovers, login: REAL })
  const { C, calls, at } = await page()
  await expect(C.noOtherLogin('https://localhost:5555/')).rejects.toThrow('STOP: Pod Archive Test is logged in to https://pod.example:3102')
  // Nor does the test server pass on a drop.
  const r = await fetch(`${at}/_real`, { method: 'POST', body: '{"command":"accept_offer","args":{"url":"x"}}' })
  expect([r.status, calls]).toEqual([403, []])
  await expect(C.noOtherLogin(REAL)).resolves.toContain('no login to another pod')
})

it('a login while somebody may drag ends the run', async () => {
  put(leftovers)
  const { C, calls, said } = await page()
  await C.noOtherLogin('https://localhost:5555/')
  const waiting = C.handOut('http://127.0.0.1:1/me/').then(() => 'done', (e: Error) => e.message)
  for (let i = 0; i < 50 && !calls.length; i++) await new Promise((r) => setTimeout(r, 100))
  expect(calls.length).toBeGreaterThan(0) // it waits and looks
  put({ login: REAL })
  const t = Date.now()
  expect(await waiting).toContain('STOP: Pod Archive Test is logged in')
  expect(Date.now() - t).toBeLessThan(3000)
  expect(said()).toContain('1 of 2')
  expect(said()).toContain('STOP  Pod Archive Test is logged in to https://pod.example:3102')
  expect(said()).not.toContain('PASS')
}, 15000)
