import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryDb } from '../src/features/transfer/db'
import { Pairs, pauseAfter, type Deps, type LoginFor, type Pair } from '../src/features/transfer/pairs'
import { shrunk } from '../src/features/transfer/sync'
import { whoText } from '../src/features/transfer/access'
import { A, ANN, B, BOB, live, PUBLIC, rules, side, text, ttl, type Side } from './transfer-pods'

let a: Side, b: Side, db: MemoryDb, now: number, held: Map<string, Promise<void>>
let gone: Record<string, ReturnType<LoginFor>>
const sides = { a: { url: `${A}n/`, webId: ANN, local: 'n/' }, b: { url: `${B}n/`, webId: BOB }, minutes: 5 }

/** One lock for all windows, as the browser has. */
const lock: Deps['lock'] = async (name, wait, work) => {
  while (held.has(name)) { if (!wait) return false; await held.get(name) }
  const job = work()
  held.set(name, job.catch(() => {}))
  try { await job } finally { held.delete(name) }
  return true
}
/** A window, or the app after a restart: only the database is shared. */
const open = async (over: Partial<Deps> = {}) => {
  const p = new Pairs({ db, lock, now: () => now, loginFor: (s) => gone[s.webId] ?? (s.webId === ANN ? a : b).login, ...over })
  await p.load()
  return p
}
const start = async (p: Pairs) => {
  const seen = await p.preview(sides, { signal: live() })
  await p.add(sides, seen.agreement)
  await idle(p)
  return seen
}
const idle = async (p: Pairs) => { while (p.running.size) await new Promise((r) => setTimeout(r, 1)) }
const later = async (p: Pairs, minutes = 5) => { now += minutes * 60_000; await p.tick(); return p.list[0] }
const did = (p: Pair, path: string) => p.last?.items.find((i) => i.path === path)?.action

beforeEach(async () => {
  a = await side(A, ANN)
  b = await side(B, BOB)
  db = new MemoryDb()
  held = new Map()
  gone = {}
  now = Date.parse('2026-12-22T10:00:00Z')
  await a.put('n/one.txt', text('one'))
  await a.put('n/doc.ttl', ttl('<#it> <http://ex/name> "n"; <http://ex/size> "1".'))
})

describe('the first run', () => {
  it('is shown first and writes nothing before', async () => {
    await b.put('n/two.txt', text('two'))
    await b.put('n/doc.ttl', ttl('<#it> <http://ex/name> "n"; <http://ex/size> "2".'))
    await b.put('n/one.txt', text('uno'))
    const p = await open()
    const seen = await p.preview(sides, { signal: live() })
    expect([...a.log, ...b.log]).toEqual([])
    expect(await db.all('pairs')).toEqual([])
    expect(await db.all('state')).toEqual([])
    expect(seen.changes.a.add.sort()).toEqual([expect.stringMatching(/^one\.conflict/), 'two.txt'])
    expect([...seen.changes.a.replace, ...seen.changes.b.replace].sort()).toEqual(expect.arrayContaining(['doc.ttl', 'doc.ttl', 'one.txt']))
    expect(seen.items.map((i) => `${i.path} ${i.action}`).sort()).toEqual(['doc.ttl merged', 'one.txt conflict-copy', 'two.txt copied-b-to-a'])
    expect(whoText(seen.readers.b)).toBe('only you')
  })
  it('creates the folder on the other side and then has nothing to do', async () => {
    const p = await open()
    expect((await start(p)).exists).toEqual({ a: true, b: false })
    expect(await b.text('n/one.txt')).toBe('one')
    expect(p.list[0]).toMatchObject({ review: null, error: null, failures: 0, last: { failed: 0 } })
    const writes = b.log.length
    await later(p)
    expect(b.log.length).toBe(writes)
    expect(did(p.list[0], 'one.txt')).toBe('copied-a-to-b') // the last thing that happened is still shown
  })
  it('never says that it waits for a person while it goes well', async () => {
    const p = await open()
    const waits: (string | null)[] = []
    p.subscribe(() => { for (const x of p.list) if (!p.running.has(x.id)) waits.push(x.review) })
    await start(p)
    expect(waits.length).toBeGreaterThan(0)
    expect(waits.filter(Boolean)).toEqual([])
  })
  it('stops when an existing file was changed after the check, and asks again', async () => {
    await b.put('n/doc.ttl', ttl('<#it> <http://ex/size> "2".'))
    const p = await open()
    const seen = await p.preview(sides, { signal: live() })
    await b.put('n/doc.ttl', ttl('<#it> <http://ex/size> "3".'))
    await p.add(sides, seen.agreement)
    await idle(p)
    expect(p.list[0].review).toMatch(/changed after you checked/)
    expect(await b.text('n/doc.ttl')).toContain('"3"')
    await later(p)
    expect(p.list[0].review).not.toBeNull()
    await p.approve(p.list[0].id, (await p.preview(p.list[0], { signal: live() })).agreement)
    expect(p.list[0].review).toBeNull()
  })
  it('refuses the same pair twice and folders inside each other', async () => {
    const p = await open()
    await start(p)
    await expect(p.preview({ a: sides.b, b: sides.a }, { signal: live() })).rejects.toThrow(/already/)
    await expect(p.preview({ a: sides.a, b: { url: `${A}n/sub/`, webId: ANN } }, { signal: live() })).rejects.toThrow(/inside/)
  })
  it('never touches the profile cards', async () => {
    const whole = { a: { url: A, webId: ANN }, b: { url: B, webId: BOB }, minutes: 5 }
    const before = [await a.text('profile/card'), await b.text('profile/card')]
    const p = await open()
    const seen = await p.preview(whole, { signal: live() })
    expect(JSON.stringify(seen.changes)).not.toContain('profile/card"')
    await p.add(whole, seen.agreement)
    await idle(p)
    expect([await a.text('profile/card'), await b.text('profile/card')]).toEqual(before)
  })
})

describe('later runs', () => {
  it('go on after a restart: only what changed is copied', async () => {
    await start(await open())
    await b.put('n/one.txt', text('one, edited there'))
    b.log.length = 0
    const p = await open()
    expect(p.list).toHaveLength(1)
    await later(p)
    expect(await a.text('n/one.txt')).toBe('one, edited there')
    expect(did(p.list[0], 'one.txt')).toBe('copied-b-to-a')
    expect(b.log).toEqual([])
    // A deletion is known as one only because the state survived.
    await a.del('n/one.txt')
    const q = await later(await open())
    expect(did(q, 'one.txt')).toBe('deleted-on-b')
    expect(await b.status('n/one.txt')).toBe(404)
  })
  it('merge edits on both sides', async () => {
    const p = await open()
    await start(p)
    await a.put('n/doc.ttl', ttl('<#it> <http://ex/name> "from a"; <http://ex/size> "1".'))
    await b.put('n/doc.ttl', ttl('<#it> <http://ex/name> "n"; <http://ex/size> "from b".'))
    expect(did(await later(p), 'doc.ttl')).toBe('merged')
    for (const s of [a, b]) {
      expect(await s.text('n/doc.ttl')).toContain('"from a"')
      expect(await s.text('n/doc.ttl')).toContain('"from b"')
    }
  })
  it('keep a file that was edited on one side and deleted on the other', async () => {
    const p = await open()
    await start(p)
    await a.del('n/one.txt')
    await b.put('n/one.txt', text('edited'))
    expect(did(await later(p), 'one.txt')).toBe('restored')
    expect(await a.text('n/one.txt')).toBe('edited')
  })
  it('run on time, not before, and not when paused or only by hand', async () => {
    const p = await open()
    await start(p)
    const id = p.list[0].id
    await b.put('n/one.txt', text('2'))
    await later(p, 4)
    expect(await a.text('n/one.txt')).toBe('one')
    await p.pause(id, true)
    await later(p, 10)
    expect(await a.text('n/one.txt')).toBe('one')
    await p.pause(id, false)
    await p.tick()
    expect(await a.text('n/one.txt')).toBe('2')
    await p.setMinutes(id, 0)
    await b.put('n/one.txt', text('3'))
    await later(p, 600)
    expect(await a.text('n/one.txt')).toBe('2')
    await p.run(id)
    expect(await a.text('n/one.txt')).toBe('3')
  })
  it('stopping deletes nothing but the list entry and its state', async () => {
    const p = await open()
    await start(p)
    const writes = [a.log.length, b.log.length]
    await p.remove(p.list[0].id)
    expect([a.log.length, b.log.length]).toEqual(writes)
    expect(await b.text('n/one.txt')).toBe('one')
    for (const t of ['pairs', 'state', 'base'] as const) expect(await db.all(t)).toEqual([])
  })
})

describe('when something is wrong', () => {
  const many = async () => { for (let i = 0; i < 8; i++) await a.put(`n/f${i}.txt`, text(`f${i}`)) }

  it.each([['all', 8], ['most', 5]])('asks before carrying over that %s files are gone', async (_, n) => {
    await many()
    const p = await open()
    await start(p)
    for (let i = 0; i < n; i++) await b.del(`n/f${i}.txt`)
    if (n === 8) { await b.del('n/one.txt'); await b.del('n/doc.ttl') }
    a.log.length = 0
    expect((await later(p)).review).toMatch(/disappeared from https:\/\/b\.example/)
    expect(a.log).toEqual([])
    const seen = await p.preview(p.list[0], { signal: live() })
    expect(seen.changes.a.delete.length).toBe(n === 8 ? 10 : 5)
    await p.approve(p.list[0].id, seen.agreement)
    expect(await a.status('n/f0.txt')).toBe(404)
    expect(p.list[0].review).toBeNull()
  })
  it('knows when a side has shrunk', () => {
    expect([shrunk(0, 0, 0), shrunk(0, 12, 12), shrunk(2, 10, 12), shrunk(4, 8, 12)]).toEqual([false, false, false, false])
    expect([shrunk(5, 7, 12), shrunk(1, 0, 1), shrunk(3, 0, 4)]).toEqual([true, true, true])
  })
  it('does not take files for deleted that a listing leaves out', async () => {
    await many()
    const p = await open()
    await start(p)
    b.hook = (m, u) => {
      if (m === 'GET' && u === `${B}n/`) return new Response(`<> <http://www.w3.org/ns/ldp#contains> ${[...Array(8)].map((_, i) => `<f${i}.txt>`).join(', ')}, <doc.ttl>.`, { headers: { 'content-type': 'text/turtle' } })
      if (u === `${B}n/one.txt`) return new Response(null, { status: 403 })
    }
    a.log.length = 0
    const q = await later(p)
    expect(a.log).toEqual([])
    expect(q.last).toMatchObject({ failed: 1, items: [{ path: 'one.txt', action: 'failed', detail: expect.stringMatching(/not certain/) }] })
  })
  it('logged out in the middle: stops, deletes nothing, and goes on after the login', async () => {
    const p = await open()
    await start(p)
    await a.put('n/one.txt', text('edited'))
    b.hook = (m) => { if (m === 'GET') b.loggedIn = false }
    await later(p)
    expect(p.list[0].error ?? p.list[0].last!.items[0]?.detail).toMatch(/log ?in/i)
    expect([await a.status('n/one.txt'), await b.status('n/one.txt')]).toEqual([200, 200])
    b.hook = undefined
    gone[BOB] = { wait: 'Log in as Bob' }
    const f = p.list[0].failures
    await later(p, 90)
    expect(p.list[0].failures).toBe(f)
    expect(p.waiting(p.list[0])).toBe('Log in as Bob')
    delete gone[BOB]
    b.loggedIn = true
    await later(p, 90)
    expect(p.list[0]).toMatchObject({ error: null, failures: 0 })
    expect(await b.text('n/one.txt')).toBe('edited')
  })
  it('changes no file whose server gives it no version', async () => {
    await b.put('n/one.txt', text('uno'))
    b.hook = async (_, __, next) => {
      const r = await next()
      const headers = new Headers(r.headers)
      headers.delete('etag')
      return new Response(r.body, { status: r.status, headers })
    }
    const p = await open()
    await start(p)
    expect(p.list[0].last!.items.filter((i) => i.action === 'failed').map((i) => i.detail)).toEqual([expect.stringMatching(/no reliable version/)])
    expect(await b.text('n/one.txt')).toBe('uno')
  })
  it('waits longer after each failure and says that it fails', async () => {
    const p = await open()
    await start(p)
    b.hook = () => { throw new TypeError('Load failed') }
    await later(p)
    expect(p.list[0]).toMatchObject({ failures: 1, error: 'Load failed' })
    const requests = () => p.list[0].failures
    await later(p, 5)
    expect(requests()).toBe(1)
    await later(p, 5)
    expect(requests()).toBe(2)
    expect([1, 2, 3, 4, 20].map((n) => pauseAfter(5, n) / 60_000)).toEqual([10, 20, 40, 60, 60])
    expect(pauseAfter(120, 3) / 60_000).toBe(120)
    b.hook = undefined
    await p.retry()
    expect(p.list[0]).toMatchObject({ failures: 0, error: null })
  })
  it('the local pod has another address: asks, and compares from the start', async () => {
    const p = await open()
    await start(p)
    gone[ANN] = { moved: true }
    expect((await later(p)).review).toMatch(/address/)
    delete gone[ANN]
    await p.rebase(p.list[0].id, (path) => A + path)
    expect(await db.all('state')).toEqual([])
    const seen = await p.preview(p.list[0], { signal: live() })
    expect(seen.items).toEqual([])
    await p.approve(p.list[0].id, seen.agreement)
    expect(p.list[0].review).toBeNull()
  })
})

describe('access', () => {
  it('says when the other side can be read by more people, and stops when that changes', async () => {
    await b.put('n/x.txt', text('x'))
    const p = await open()
    expect((await start(p)).agreement.wider).toEqual({})
    await b.put('n/.acl', rules(`${B}n/`, BOB, PUBLIC))
    await a.put('n/new.txt', text('new'))
    expect((await later(p)).review).toMatch(/can now be read by everyone/)
    expect(await b.status('n/new.txt')).toBe(404)
    const seen = await p.preview(p.list[0], { signal: live() })
    expect(seen.agreement.wider).toEqual({ b: 'everyone' })
    await p.approve(p.list[0].id, seen.agreement)
    expect(await b.text('n/new.txt')).toBe('new')
  })
  it('never opens a folder that has stricter rules of its own', async () => {
    await a.put('n/.acl', rules(`${A}n/`, ANN, PUBLIC))
    await a.put('n/diary/day.txt', text('secret'))
    await a.put('n/diary/.acl', rules(`${A}n/diary/`, ANN))
    await b.put('n/.acl', rules(`${B}n/`, BOB, PUBLIC))
    const p = await open()
    const seen = await start(p)
    expect(seen.items.find((i) => i.action === 'failed')).toMatchObject({ path: 'diary/day.txt', detail: expect.stringMatching(/rules of its own/) })
    expect(await b.status('n/diary/day.txt')).toBe(404)
    expect(await b.stranger('n/one.txt')).toBe(200)
    await b.put('n/diary/.acl', rules(`${B}n/diary/`, BOB))
    await later(p, 60)
    expect(await b.text('n/diary/day.txt')).toBe('secret')
    expect(await b.stranger('n/diary/day.txt')).toBe(401)
  })
})

describe('after weeks', () => {
  const weeks = 60 * 24 * 40
  it('one side empty: asks, also when files are gone from the other side, too', async () => {
    await a.put('n/two.txt', text('two'))
    await start(await open())
    await a.del('n/two.txt')
    for (const f of ['one.txt', 'two.txt', 'doc.ttl']) await b.del(`n/${f}`)
    a.log.length = 0
    const p = await open()
    expect((await later(p, weeks)).review).toMatch(/2 files of 3 disappeared from https:\/\/b/)
    expect(a.log).toEqual([])
  })
  it('the folder itself gone: changes nothing and says so', async () => {
    await start(await open())
    for (const f of ['one.txt', 'doc.ttl', '']) await b.del(`n/${f}`)
    a.log.length = b.log.length = 0
    expect((await later(await open(), weeks)).error).toMatch(/no longer exists/)
    expect([a.log, b.log]).toEqual([[], []])
  })
  it('logged out: waits without a request, then goes on', async () => {
    await start(await open())
    await a.put('n/one.txt', text('newer'))
    gone[BOB] = { wait: 'Log in' }
    let asked = 0
    a.hook = b.hook = () => { asked++ }
    const p = await open()
    expect(await later(p, weeks)).toMatchObject({ failures: 0, review: null })
    expect(asked).toBe(0)
    delete gone[BOB]
    await p.tick()
    expect(await b.text('n/one.txt')).toBe('newer')
  })
  it('the record of the last sync lost: asks', async () => {
    await start(await open())
    await db.clear('state', '')
    await a.del('n/one.txt')
    a.log.length = 0
    expect((await later(await open(), weeks)).review).toMatch(/record/)
    expect(a.log).toEqual([])
  })
})

describe('folders that belong together', () => {
  const pair = (x: [Side, string], y: [Side, string]) => { const s = ([o, path]: [Side, string]) => ({ url: (o === a ? A : B) + path, webId: o === a ? ANN : BOB }); return { a: s(x), b: s(y), minutes: 5 } }
  const make = async (p: Pairs, s: ReturnType<typeof pair>) => { await p.add(s, (await p.preview(s, { signal: live() })).agreement); await idle(p) }
  it('a shared folder passes changes and deletions on, and comes to rest', async () => {
    const p = await open()
    await make(p, pair([a, 'n/'], [b, 'n/']))
    await make(p, pair([b, 'n/'], [a, 'third/']))
    await a.put('n/one.txt', text('2'))
    await a.del('n/doc.ttl')
    await later(p); await later(p); await later(p)
    expect([await a.text('third/one.txt'), await a.status('third/doc.ttl')]).toEqual(['2', 404])
    a.log.length = b.log.length = 0
    await later(p)
    expect([a.log, b.log]).toEqual([[], []])
  })
  it('refuses a ring, also through folders inside each other', async () => {
    const p = await open()
    await make(p, pair([a, 'n/'], [b, 'n/']))
    await make(p, pair([b, 'n/'], [a, 'third/']))
    for (const s of [pair([a, 'third/'], [a, 'n/']), pair([b, ''], [a, 'n/sub/']), pair([a, 'third/x/'], [b, 'n/y/'])]) {
      await expect(p.preview(s, { signal: live() })).rejects.toThrow(/circle/)
      await expect(p.add(s, { touch: new Map(), wider: {}, there: { a: [], b: [] } })).rejects.toThrow(/circle/)
    }
    await p.preview(pair([a, 'third/'], [b, 'elsewhere/']), { signal: live() })
  })
  it.each(['n/', 'n/inside/', ''])('stops when both addresses lead to the same pod: %j', async (path) => {
    // The second address is a proxy to the first pod.
    const alias = 'https://proxy.example/me/'
    const login: Side['login'] = { webId: BOB, fetch: (u, i) => a.login.fetch(String(u).replace(alias, A), i) }
    const p = await open({ loginFor: (s) => (s.webId === BOB ? login : a.login) })
    const s = { a: sides.a, b: { url: alias + path, webId: BOB }, minutes: 5 }
    const seen = await p.preview(s, { signal: live() })
    await p.add(s, seen.agreement)
    await idle(p)
    expect(p.list[0]).toMatchObject({ error: expect.stringMatching(/same folder/), last: null })
    expect(await a.text('n/')).not.toMatch(/data-kitchen-check|inside/)
    await later(p, 600)
    expect(p.list[0].last).toBeNull()
  })
})

describe('folders inside each other under another address', () => {
  // The second address is a pod of its own to everybody who uses it, but lies deep in the first folder.
  const alias = 'https://proxy.example/x/'
  const inner = `${A}n/deep/`
  const proxy: Side['login'] = { webId: BOB, fetch: async (u, i) => {
    const r = await a.login.fetch(String(u).replace(alias, inner), i)
    const headers = new Headers(r.headers)
    if (headers.has('link')) headers.set('link', headers.get('link')!.replaceAll(inner, alias))
    const body = [204, 205, 304].includes(r.status) || i?.method === 'HEAD' ? null : (await r.text()).replaceAll(inner, alias)
    return new Response(body, { status: r.status, headers })
  } }
  it.each([['second in first', false, true], ['second in first, not there yet', false, false], ['first in second', true, true]])('%s: refused, and nothing stays behind', async (_, turned, exists) => {
    await a.put('n/deep/.acl', rules(inner, ANN, `acl:agent <${BOB}>`))
    await a.put('n/deep/other.txt', text('o'))
    if (exists) await a.put('n/deep/er/file.txt', text('f'))
    const p = await open({ loginFor: (s) => (s.webId === BOB ? proxy : a.login) })
    const [x, y] = [{ url: `${A}n/`, webId: ANN }, { url: `${alias}er/`, webId: BOB }]
    const s = { ...(turned ? { a: y, b: x } : { a: x, b: y }), minutes: 5 }
    await p.add(s, (await p.preview(s, { signal: live() })).agreement)
    await idle(p)
    expect(p.list[0]).toMatchObject({ error: expect.stringMatching(/inside the other/), last: null })
    expect(await a.status('n/deep/er/')).toBe(exists ? 200 : 404)
    expect(a.log.filter((l) => !l.includes('data-kitchen-check') && l !== 'DELETE n/deep/er/')).toEqual([])
    for (const f of ['n/', 'n/deep/', ...(exists ? ['n/deep/er/'] : [])]) expect(await a.text(f)).not.toContain('data-kitchen-check')
    expect(await db.all('checks')).toEqual([])
  })
  it('check files of others are not synced', async () => {
    const name = 'data-kitchen-check-0b6cbd5e-6e0c-4b0a-9f0e-3a4d1c2b5a69.txt'
    await a.put(`n/${name}`, text(''))
    const p = await open()
    expect(JSON.stringify((await start(p)).changes)).not.toContain('check')
    expect(await b.status(`n/${name}`)).toBe(404)
    expect(JSON.stringify(p.list[0].last)).not.toContain('check')
  })
})

describe('two windows', () => {
  it('one run per pair at a time', async () => {
    const [p, q] = [await open(), await open()]
    await start(p)
    await q.load()
    const id = p.list[0].id
    await a.put('n/one.txt', text('2'))
    expect((await Promise.all([p.run(id), q.run(id), p.run(id)])).filter(Boolean)).toHaveLength(1)
    await p.remove(id)
    expect(await q.run(id)).toBe(true) // it had the lock, saw that the pair is gone and did nothing
    expect(await db.all('state')).toEqual([])
  })
  it('two apps with lists of their own sync the same folders at once and lose nothing', async () => {
    const p = await open()
    await start(p)
    db = new MemoryDb()
    held = new Map()
    const q = await open({ lock: async (_, __, w) => { await w(); return true } })
    await start(q)
    for (let i = 0; i < 6; i++) {
      await a.put('n/doc.ttl', ttl(`<#it> <http://ex/name> "a${i}"; <http://ex/size> "1".`))
      await b.put(`n/b${i}.txt`, text(`b${i}`))
      await a.put('n/one.txt', text(`one ${i}`))
      now += 3_600_000
      await Promise.all([p.tick(), q.tick()])
    }
    now += 3_600_000
    await p.tick(); await q.tick(); now += 3_600_000; await p.tick()
    expect(p.list[0].review).toBeNull()
    expect(await b.text('n/doc.ttl')).toContain('"a5"')
    const all = await Promise.all([a, b].map(async (s) => (await s.text('n/')).match(/[\w.-]+\.txt/g)!.sort().filter((x, i, l) => l.indexOf(x) === i)))
    expect(all[0]).toEqual(all[1])
    for (const f of all[0]) expect(await b.text(`n/${f}`)).toBe(await a.text(`n/${f}`))
    for (let i = 0; i < 6; i++) expect(await a.text(`n/b${i}.txt`)).toBe(`b${i}`)
    expect(await a.text('n/one.txt')).toBe('one 5')
  })
})
