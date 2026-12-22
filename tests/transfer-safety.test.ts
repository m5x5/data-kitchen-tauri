/** What must never cost anybody a file: removal and sync together, servers without conditions, interruptions. */
import { beforeEach, describe, expect, it } from 'vitest'
import { previewCopy, removeOriginals, runCopy, type CopyJob } from '../src/features/transfer/copy'
import { MemoryDb } from '../src/features/transfer/db'
import { LoggedOut, strict } from '../src/features/transfer/login'
import { Pairs, type Deps, type LoginFor } from '../src/features/transfer/pairs'
import { previewSync, DbState } from '../src/features/transfer/sync'
import { A, ANN, B, BOB, live, side, text, type Hook, type Side } from './transfer-pods'

let a: Side, b: Side, db: MemoryDb, now: number, held: Map<string, Promise<void>>, p: Pairs, gone: Record<string, ReturnType<LoginFor>>
const lock: Deps['lock'] = async (name, wait, work) => {
  while (held.has(name)) { if (!wait) return false; await held.get(name) }
  const job = work()
  held.set(name, job.catch(() => {}))
  try { await job } finally { held.delete(name) }
  return true
}
const open = async (over: Partial<Deps> = {}) => { const x = new Pairs({ db, lock, now: () => now, loginFor: (s) => gone[s.webId] ?? (s.webId === ANN ? a : b).login, ...over }); await x.load(); return x }
const idle = async () => { while (p.running.size) await new Promise((r) => setTimeout(r, 1)) }
const later = async () => { now += 3_600_000; await p.tick(); return p.list[0] }
const sides = { a: { url: `${A}x/`, webId: ANN }, b: { url: `${B}x/`, webId: BOB }, minutes: 5 }
const sync = async (s = sides) => { await p.add(s, (await p.preview(s, { signal: live() })).agreement); await idle() }
const job = (extra: Partial<CopyJob> = {}): CopyJob => ({ source: `${B}x/f.txt`, from: b.login, into: `${A}x/`, to: a.login, conflicts: 'skip', ...extra })
const copy = async (j: CopyJob) => runCopy(await previewCopy(j, { signal: live() }), { checks: p.checks, signal: live() })
const remove = (j: CopyJob, signal = live()) => removeOriginals(j, { pairs: p, signal })
const changes = (s: Side) => s.log.filter((l) => !l.includes('data-kitchen-check'))
/** A server that does what it is told, whatever the conditions say. */
const careless = (s: Side): Hook => (m, u, next) => (m === 'PUT' || m === 'DELETE' ? s.pod.fetch(u, m === 'DELETE' ? { method: m } : { ...text(''), body: 'overwritten' }) as Promise<Response> : next())

const alias = 'https://proxy.example/z/'
/** The second pod under another address. */
const proxy = () => ({ webId: BOB, fetch: (async (u, i) => {
  const r = await b.login.fetch(String(u).replace(alias, B), i)
  const h = new Headers(r.headers)
  if (h.has('link')) h.set('link', h.get('link')!.replaceAll(B, alias))
  return new Response([204, 205].includes(r.status) || i?.method === 'HEAD' ? null : (await r.text()).replaceAll(B, alias), { status: r.status, headers: h })
}) as Side['login']['fetch'] })

beforeEach(async () => {
  a = await side(A, ANN); b = await side(B, BOB)
  db = new MemoryDb(); held = new Map(); gone = {}; now = Date.parse('2026-12-22T10:00:00Z')
  p = await open()
  await a.put('x/f.txt', text('f')); await a.put('x/g.txt', text('g')); await a.put('x/deep/h.txt', text('h'))
})

describe('originals in a synced folder', () => {
  it('are not removed: the sync would delete the copy, too', async () => {
    await sync()
    expect((await copy(job())).complete).toBe(true)
    await remove(job()).catch(() => {})
    await later()
    expect([await a.status('x/f.txt'), await b.status('x/f.txt')]).toEqual([200, 200])
    await expect(remove(job())).rejects.toThrow(/kept in sync[^]*[Ss]top/)
  })
  it.each([['the folder itself', 'x/'], ['a folder around it', ''], ['a folder in it', 'x/deep/']])('%s, also while the sync is paused', async (_, path) => {
    await sync()
    await p.pause(p.list[0].id, true)
    const j = job({ source: B + path, into: `${A}other/` })
    await copy(j)
    b.log.length = 0
    await expect(remove(j)).rejects.toThrow(/kept in sync/)
    expect(changes(b)).toEqual([])
  })
  it.each(['x/', 'x/deep/', ''])('are found under another address, too: %j', async (path) => {
    await sync()
    const from = proxy()
    for (const source of [alias + path, ...(path === 'x/' ? [`${alias}x/f.txt`] : [])]) {
      const j = job({ source, from, into: `${A}other/` })
      await copy(j)
      b.log.length = 0
      await expect(remove(j)).rejects.toThrow(/kept in sync/)
      expect(changes(b)).toEqual([])
    }
    expect(await db.all('checks')).toEqual([])
    expect(await b.text('x/')).not.toContain('data-kitchen-check')
  })
  it('are not removed when it cannot be found out', async () => {
    await sync()
    await b.put('n/f.txt', text('n'))
    const j = job({ source: `${B}n/f.txt`, into: `${A}other/` })
    await copy(j)
    gone[ANN] = { wait: 'Waiting for the login as Ann.' }
    await expect(remove(j)).rejects.toThrow(/not certain[^]*Waiting for the login/)
    gone = {}
    expect((await remove(j)).removed).toEqual(['f.txt'])
  })
  it('no sync can be added while originals are removed', async () => {
    await b.put('x/f.txt', text('f')); await b.put('x/g.txt', text('g'))
    const j = job({ source: `${B}x/`, into: `${A}other/` })
    await copy(j)
    const { agreement } = await p.preview(sides, { signal: live() })
    const other = await open()
    let said = ''
    b.hook = async (m, u) => { if (m === 'DELETE' && !u.includes('check') && !said) said = await other.add(sides, agreement).then(() => 'added', (e) => e.message) }
    expect((await remove(j)).removed.sort()).toEqual(['f.txt', 'g.txt'])
    expect(said).toMatch(/being removed/)
    expect(await db.all('pairs')).toEqual([])
  })
  it('stop when a sync appears all the same', async () => {
    await b.put('x/f.txt', text('f')); await b.put('x/g.txt', text('g')); await b.put('x/i.txt', text('i'))
    const j = job({ source: `${B}x/`, into: `${A}other/` })
    await copy(j)
    b.hook = async (m, u) => { if (m === 'DELETE' && !u.includes('check')) await db.put('pairs', 'new', { id: 'new', ...sides }) }
    await expect(remove(j)).rejects.toThrow(/sync/)
    expect(changes(b).filter((l) => l.startsWith('DELETE'))).toHaveLength(1)
  })
  it('a sync that was checked before the removal does not bring them back', async () => {
    await b.put('x/f.txt', text('f'))
    const j = job({ source: `${B}x/f.txt`, into: `${A}other/` })
    await copy(j)
    const seen = await p.preview(sides, { signal: live() })
    expect((await remove(j)).removed).toEqual(['f.txt'])
    await p.add(sides, seen.agreement)
    await idle()
    expect(await b.status('x/f.txt')).toBe(404)
    expect(await a.status('x/f.txt')).toBe(200)
    expect(p.list[0].review).toMatch(/disappeared|gone/)
  })
  it('a sync added after the removal shows what it does and deletes nothing', async () => {
    await b.put('x/f.txt', text('f'))
    const j = job({ source: `${B}x/f.txt`, into: `${A}other/` })
    await copy(j); await remove(j)
    const seen = await p.preview(sides, { signal: live() })
    expect(seen.changes).toMatchObject({ a: { delete: [] }, b: { delete: [], add: expect.arrayContaining(['f.txt']) } })
    a.log.length = 0
    await p.add(sides, seen.agreement); await idle(); await later()
    expect(changes(a)).toEqual([])
    expect(await a.status('x/f.txt')).toBe(200)
  })
})

describe('what could not be looked at is not taken for empty', () => {
  // The source is a folder deep in the synced one, under another address. Only the check file shows that.
  const deep = () => job({ source: `${alias}x/deep/`, from: proxy(), into: `${A}other/` })
  it.each<[string, () => Response]>([
    ['503', () => new Response(null, { status: 503 })],
    ['429', () => new Response(null, { status: 429 })],
    ['403', () => new Response(null, { status: 403 })],
    ['network error', () => { throw new TypeError('Load failed') }],
  ])('a folder that cannot be listed once: %s', async (_, fail) => {
    await sync()
    await copy(deep())
    let armed = false, failed = 0
    b.hook = (m, u) => {
      if (m === 'PUT' && u.includes('x/deep/data-kitchen-check')) armed = true
      if (armed && !failed && m === 'GET' && u === `${B}x/deep/`) { failed++; return fail() }
    }
    b.log.length = 0
    await expect(remove(deep())).rejects.toThrow(/not certain/)
    expect(failed).toBe(1)
    expect(changes(b)).toEqual([])
    b.hook = undefined
    await later()
    expect([await a.status('x/deep/h.txt'), await b.status('x/deep/h.txt')]).toEqual([200, 200])
    expect(await db.all('checks')).toEqual([])
  })
  it('a folder that is gone is skipped', async () => {
    await b.put('x/old/o.txt', text('o'))
    await sync()
    await b.put('n/f.txt', text('n'))
    const j = job({ source: `${B}n/`, into: `${A}other/` })
    await copy(j)
    let asked = 0
    b.hook = (m, u) => { if (m === 'GET' && u === `${B}x/old/`) { asked++; return new Response(null, { status: 404 }) } }
    expect((await remove(j)).removed).toEqual(['f.txt'])
    expect(asked).toBeGreaterThan(0)
  })
  it('a login that ends while the check file is looked for', async () => {
    const side = { url: `${B}x/`, login: { ...b.login, answers: () => true, fetch: ((u, i) => (String(u) === `${B}${String(u).split('/').pop()}` && String(u).includes('check') ? Promise.reject(new LoggedOut(BOB)) : b.login.fetch(u, i))) as Side['login']['fetch'] } }
    await b.put('x/f.txt', text('f'))
    // The same path on another host: the check file is looked for around the synced folder, too.
    const from = { url: 'https://proxy.example/me/', login: { webId: BOB, fetch: ((u, i) => b.login.fetch(String(u).replace('https://proxy.example/me/', B), i)) as Side['login']['fetch'] } }
    await expect(p.checks.meets(from, true, [side], live())).rejects.toThrow(LoggedOut)
  })
  it('an address that the login never answered does not stop the check', async () => {
    const own = b.login
    const side = { url: `${B}x/`, login: strict(BOB, own.fetch, (u) => u.startsWith(`${B}x/`)) }
    await b.put('x/f.txt', text('f')); await b.put('n/f.txt', text('f'))
    expect(await p.checks.meets({ url: `${A}other/`, login: a.login }, true, [side], live())).toBeNull()
  })
  it.each([503, 403])('the original under another address, and the check file answers %s: not removed', async (status) => {
    await b.put('n/f.txt', text('n'))
    const j = job({ source: `${B}n/f.txt`, into: `${alias}n/`, to: proxy() })
    b.hook = (m, u) => (m === 'HEAD' && u.startsWith(`${B}n/data-kitchen-check`) ? new Response(null, { status }) : undefined)
    await expect(remove(j)).rejects.toThrow(/not certain/)
    expect(await b.text('n/f.txt')).toBe('n')
  })
  it('a new folder is only taken away again when it is empty', async () => {
    await b.del('x/')
    const other = { url: `${B}x/new/`, login: b.login }
    const from = { url: `${alias}x/`, login: proxy() }
    await b.put('x/f.txt', text('f'))
    // A server that deletes full folders, and somebody who is quick.
    b.hook = async (m, u, next) => {
      if (m === 'DELETE' && u.includes('new/data-kitchen-check')) { const r = await next(); await b.put('x/new/theirs.txt', text('t')); return r }
      if (m === 'DELETE' && u === `${B}x/new/`) { await b.del('x/new/theirs.txt'); return next() }
    }
    await expect(p.checks.separate(other, from, live())).rejects.toThrow(/same folder/)
    expect(await b.status('x/new/theirs.txt')).toBe(200)
  })
})

describe('a server that ignores conditions', () => {
  it('no originals are removed', async () => {
    await b.put('n/f.txt', text('n'))
    const j = job({ source: `${B}n/`, into: `${A}other/` })
    await copy(j)
    b.hook = careless(b)
    await expect(remove(j)).rejects.toThrow(/changed a moment before/)
    expect(await b.text('n/f.txt')).toBe('n')
    expect(await db.all('checks')).toEqual([])
    expect(await b.text('n/')).not.toContain('data-kitchen-check')
    // It is asked once.
    b.log.length = 0
    await expect(remove(j)).rejects.toThrow(/changed a moment before/)
    expect(b.log).toEqual([])
  })
  it('nothing is replaced, a plain copy goes on', async () => {
    await b.put('in/x/f.txt', text('old'))
    let asked = 0
    // Only conditions that fail are ignored.
    b.hook = async (m, u, next) => { const r = await next(); if (r.status !== 412) return r; asked++; return u.includes('check') ? b.pod.fetch(u, m === 'DELETE' ? { method: m } : text('')) as Promise<Response> : r }
    const j = job({ source: `${A}x/`, from: a.login, into: `${B}in/`, to: b.login, conflicts: 'overwrite' })
    await expect(copy(j)).rejects.toThrow(/changed a moment before/)
    expect(asked).toBeGreaterThan(0)
    expect(await b.text('in/x/f.txt')).toBe('old')
    expect(await copy({ ...j, conflicts: 'skip' })).toMatchObject({ copied: 2, kept: ['f.txt'], complete: true })
  })
  it('nothing is synced', async () => {
    await b.put('x/f.txt', text('other'))
    const seen = await p.preview(sides, { signal: live() })
    b.hook = careless(b)
    a.log.length = b.log.length = 0
    await p.add(sides, seen.agreement); await idle()
    expect(p.list[0]).toMatchObject({ last: null, error: expect.stringMatching(/changed a moment before/) })
    expect([changes(a), changes(b)]).toEqual([[], []])
    await expect(p.preview({ ...sides, a: { url: `${A}y/`, webId: ANN } }, { signal: live() })).rejects.toThrow(/a moment before/)
  })
  it('a pair from an earlier session is asked again before its first change', async () => {
    await sync()
    p = await open()
    await a.put('x/f.txt', text('2'))
    b.hook = careless(b)
    expect((await later()).error).toMatch(/a moment before/)
    expect(await b.text('x/f.txt')).toBe('f')
  })
})

it('without strong versions nothing is removed or replaced, whatever the page allows', async () => {
  const j = job({ source: `${A}x/`, from: a.login, into: `${B}in/`, to: b.login })
  await copy(j)
  const weak: Hook = async (m, u, next) => { const r = await next(); const h = new Headers(r.headers); if (h.has('etag') && !u.includes('check')) h.set('etag', `W/${h.get('etag')!.replace(/^W\//, '')}`); return new Response([204, 205, 304].includes(r.status) || m === 'HEAD' ? null : await r.arrayBuffer(), { status: r.status, headers: h }) }
  a.hook = weak
  const r = await remove(j)
  expect(r.removed).toEqual([])
  expect(r.stayed).toContainEqual({ path: 'f.txt', reason: expect.stringMatching(/reliable version/) })
  expect(await a.status('x/f.txt')).toBe(200)
  a.hook = undefined
  b.hook = weak
  await a.put('x/f.txt', text('newer'))
  const q = await copy({ ...j, conflicts: 'overwrite' })
  expect(q).toMatchObject({ copied: 0, complete: false })
  expect(q.problems).toContainEqual({ path: 'f.txt', reason: expect.stringMatching(/reliable version/) })
  expect(await b.text('in/x/f.txt')).toBe('f')
})

describe('interrupted', () => {
  it('no network in the middle of a removal: every file is still somewhere, and the next one finishes', async () => {
    const j = job({ source: `${A}x/`, from: a.login, into: `${B}in/`, to: b.login })
    await copy(j)
    let n = 0
    // The second answer is lost on the way back, although the file is deleted.
    a.hook = async (m, u, next) => { if (m === 'DELETE' && !u.includes('check') && ++n >= 2) { if (n === 2) await next(); throw new TypeError('Load failed') } }
    await expect(remove(j)).rejects.toThrow('Load failed')
    for (const f of ['f.txt', 'g.txt', 'deep/h.txt']) expect(await b.text(`in/x/${f}`)).toBe(f.at(-5))
    a.hook = undefined
    expect(await copy(j)).toMatchObject({ copied: 0, complete: true })
    expect((await remove(j)).stayed).toEqual([])
    expect(await a.status('x/deep/')).toBe(404)
  })
  it('cancelled while originals are removed', async () => {
    const j = job({ source: `${A}x/`, from: a.login, into: `${B}in/`, to: b.login })
    await copy(j)
    const stop = new AbortController()
    a.hook = async (m, u, next) => { if (m === 'DELETE' && !u.includes('check')) { const r = await next(); stop.abort(); return r } }
    await expect(remove(j, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(changes(a).filter((l) => l.startsWith('DELETE'))).toHaveLength(1)
    a.hook = undefined
    await copy(j)
    expect((await remove(j)).stayed).toEqual([])
    for (const f of ['f.txt', 'g.txt', 'deep/h.txt']) expect(await b.text(`in/x/${f}`)).toBe(f.at(-5))
  })
  it('no network in the middle of a sync: nothing is lost, nothing is doubled', async () => {
    for (let i = 0; i < 30; i++) await a.put(`x/n${i}.txt`, text(`n${i}`))
    let n = 0
    b.hook = async (m, u, next) => { if (m === 'PUT' && !u.includes('check') && u.endsWith('.txt') && ++n > 12) { if (n % 2) await next(); throw new TypeError('Load failed') } }
    await sync()
    expect(p.list[0].last?.failed ?? p.list[0].error).toBeTruthy()
    b.hook = undefined
    if (p.list[0].review) await p.approve(p.list[0].id, (await p.preview(p.list[0], { signal: live() })).agreement)
    else await later()
    expect(p.list[0].last?.failed).toBe(0)
    for (let i = 0; i < 30; i++) expect(await b.text(`x/n${i}.txt`)).toBe(`n${i}`)
    expect((await a.text('x/')) + (await b.text('x/'))).not.toMatch(/conflict|check/)
    a.log.length = b.log.length = 0
    await later()
    expect([a.log, b.log]).toEqual([[], []])
  })
  it.each([false, true])('cancelled in the middle of a sync, then files are edited that were copied: no conflict copies (server without versions in its answers: %s)', async (silent) => {
    for (let i = 0; i < 30; i++) await a.put(`x/n${i}.txt`, text(`n${i}`))
    let n = 0
    b.hook = async (m, u, next) => {
      if (m !== 'PUT' || u.includes('check') || !u.endsWith('.txt')) return
      const r = await next()
      if (++n === 12) p.cancel(p.list[0].id)
      return silent ? new Response(null, { status: r.status }) : r
    }
    await sync()
    b.hook = undefined
    const there = (await b.text('x/')).match(/n\d+\.txt/g)!.filter((x, i, l) => l.indexOf(x) === i)
    expect(there.length).toBeGreaterThan(5)
    expect(there.length).toBeLessThan(30)
    for (const f of there) await a.put(`x/${f}`, text(`edited ${f}`))
    const seen = await p.preview(p.list[0], { signal: live() })
    expect(seen.items.filter((i) => i.action === 'conflict-copy')).toEqual([])
    await p.approve(p.list[0].id, seen.agreement)
    for (const f of there) expect(await b.text(`x/${f}`)).toBe(`edited ${f}`)
    expect((await a.text('x/')) + (await b.text('x/'))).not.toContain('conflict')
  })
})

it('a later sync that was cancelled does not count as in sync', async () => {
  await sync()
  await a.put('x/f.txt', text('2')); await a.put('x/g.txt', text('2'))
  b.hook = (m, u) => { if (m === 'PUT' && u.endsWith('.txt')) p.cancel(p.list[0].id) }
  await p.run(p.list[0].id)
  expect(p.list[0]).toMatchObject({ error: expect.stringMatching(/cancelled/), failures: 0, review: null })
  b.hook = undefined
  await p.run(p.list[0].id)
  expect(p.list[0].error).toBeNull()
  expect([await b.text('x/f.txt'), await b.text('x/g.txt')]).toEqual(['2', '2'])
})

describe('a small folder that disappears', () => {
  it('asks first, then deletes it with its folders', async () => {
    for (let i = 0; i < 20; i++) await a.put(`x/n${i}.txt`, text(`n${i}`))
    await a.put('x/deep/er/i.txt', text('i'))
    await sync()
    await b.del('x/deep/er/i.txt'); await b.del('x/deep/er/'); await b.del('x/deep/h.txt'); await b.del('x/deep/')
    a.log.length = 0
    expect((await later()).review).toMatch(/deep\/ disappeared/)
    expect(a.log).toEqual([])
    const seen = await p.preview(p.list[0], { signal: live() })
    expect(seen.items.filter((i) => i.action === 'failed')).toEqual([])
    expect(seen.changes.a.delete.sort()).toEqual(['deep/', 'deep/er/', 'deep/er/i.txt', 'deep/h.txt'])
    await p.approve(p.list[0].id, seen.agreement)
    expect(await a.status('x/deep/')).toBe(404)
  })
  it('one file of a folder is an ordinary deletion', async () => {
    await a.put('x/deep/i.txt', text('i'))
    await sync()
    await b.del('x/deep/i.txt')
    expect((await later()).review).toBeNull()
    expect(await a.status('x/deep/i.txt')).toBe(404)
  })
})

it('the synced folder itself can be created, but never deleted or replaced', async () => {
  const { guarded } = await import('../src/features/transfer/sync')
  const none = () => {}
  const f = { a: { url: `${A}x/`, login: a.login }, b: { url: `${B}x/`, login: b.login } }
  const g = guarded(f, { a: a.login.fetch, b: b.login.fetch }, [], { touch: none, wider: none, before: none, listed: none, ready: async () => {} }, live())
  for (const init of [{ method: 'DELETE' }, { method: 'PUT', body: '' }, { method: 'POST' }]) await expect(g.a(`${A}x/`, init)).rejects.toThrow(/Refused/)
  expect(a.log).toEqual([])
  expect((await previewSync(f, new DbState(db, 'q'), { signal: live() })).exists.b).toBe(false)
})
