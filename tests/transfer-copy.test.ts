import { beforeEach, describe, expect, it } from 'vitest'
import { copyAddress, copyProblem, previewCopy, removeOriginals, runCopy, Stopped, type CopyJob } from '../src/features/transfer/copy'
import { Checks } from '../src/features/transfer/checks'
import { MemoryDb } from '../src/features/transfer/db'
import { Pairs } from '../src/features/transfer/pairs'
import { LoggedOut } from '../src/features/transfer/login'
import { whoText } from '../src/features/transfer/access'
import { A, ANN, B, BOB, live, PUBLIC, rules, side, text, ttl, type Side } from './transfer-pods'

let a: Side, b: Side, db: MemoryDb, checks: Checks, pairs: Pairs
const CHECK = 'data-kitchen-check-0b6cbd5e-6e0c-4b0a-9f0e-3a4d1c2b5a69.txt'
const job = (extra: Partial<CopyJob> = {}): CopyJob => ({ source: `${A}n/`, from: a.login, into: `${B}in/`, to: b.login, conflicts: 'skip', ...extra })
const look = (j = job()) => previewCopy(j, { signal: live() })
const go = async (j = job()) => runCopy(await look(j), { checks, signal: live() })
const remove = (j = job()) => removeOriginals(j, { pairs, signal: live() })

beforeEach(async () => {
  db = new MemoryDb()
  pairs = new Pairs({ db, lock: async (_, __, w) => { await w(); return true }, now: Date.now, loginFor: () => ({ wait: 'none' }) })
  checks = pairs.checks
  a = await side(A, ANN)
  b = await side(B, BOB)
  await a.put('n/x.txt', text('x'))
  await a.put('n/sub/y.ttl', ttl(`<#it> <http://purl.org/dc/terms/title> "y"; <http://purl.org/dc/terms/relation> <${A}n/x.txt>; <http://purl.org/dc/terms/creator> <${ANN}>.`))
  await a.put('n/pic.png', text('\u0001\u0002\u0003', 'image/png'))
  await b.put('in/keep.txt', text('keep'))
})

describe('the check before copying', () => {
  it('writes nothing and says what would happen', async () => {
    await b.put('in/n/x.txt', text('another x'))
    const p = await look()
    expect(b.log).toEqual([])
    expect(a.log).toEqual([])
    expect(p).toMatchObject({ address: `${B}in/n/`, exists: true, kept: ['x.txt'], replace: [], problems: [], wider: [] })
    expect(p.add.sort()).toEqual(['pic.png', 'sub/y.ttl'])
    expect(whoText(p.readers)).toBe('only you')
  })
  it('says what is replaced and what is already the same', async () => {
    await b.put('in/n/x.txt', text('another x'))
    await b.put('in/n/pic.png', text('\u0001\u0002\u0003', 'image/png'))
    expect(await look()).toMatchObject({ kept: ['x.txt'], same: ['pic.png'] })
    const p = await look(job({ conflicts: 'overwrite' }))
    expect(p.replace.sort()).toEqual(['pic.png', 'x.txt'])
    expect(p.add).toEqual(['sub/y.ttl'])
  })
  it('does not load files whose content does not matter yet', async () => {
    const got: string[] = []
    a.hook = (m, u) => { if (m === 'GET') got.push(u.slice(A.length)) }
    await look()
    expect(got).not.toContain('n/pic.png')
    expect(got).toContain('n/sub/y.ttl')
  })
  it('can be cancelled', async () => {
    const stop = new AbortController()
    a.hook = (_, u) => { if (u.endsWith('y.ttl')) stop.abort() }
    await expect(previewCopy(job(), { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('refuses a folder inside itself, the same place, and a target that may only be read', async () => {
    expect(copyProblem(`${A}n/`, `${A}n/sub/`)).toMatch(/inside/)
    expect(copyProblem(`${A}n/`, A)).toMatch(/already there/)
    expect(copyProblem(`${A}n/x.txt`, `${A}n/`)).toMatch(/already there/)
    expect(copyProblem(`${A}n/x.txt`, `${A}n/sub/`)).toBeNull()
    expect(copyAddress(`${A}n/x.txt`, `${B}in/`)).toBe(`${B}in/x.txt`)
    expect(copyProblem('http://localhost:3000/n/', 'http://127.0.0.1:3000/')).toMatch(/already there/)
    expect(copyProblem('http://[::1]:3000/n/', 'http://127.0.0.1:3000/n/sub/')).toMatch(/inside/)
    expect(copyProblem('http://localhost:3000/n/', 'http://127.0.0.1:3001/')).toBeNull()
    expect(copyProblem(`${A}%6E/`, A)).toMatch(/already there/)
    b.hook = (m, u) => (m === 'HEAD' && u === `${B}in/` ? new Response(null, { headers: { 'wac-allow': 'user="read",public="read"' } }) : undefined)
    await expect(look()).rejects.toThrow(/may only read/)
  })
})

describe('copying', () => {
  it('copies, rewrites links and the person, verifies, and leaves the source alone', async () => {
    const r = await go()
    expect(r).toMatchObject({ copied: 3, verified: 3, complete: true, problems: [], strongVersions: true })
    const y = await b.text('in/n/sub/y.ttl')
    expect(y).toContain(`${B}in/n/x.txt`)
    expect(y).toContain(BOB)
    expect(y).not.toContain(A)
    expect(a.log).toEqual([])
    expect((await go()).same).toBe(3)
  })
  it('copies one file and nothing next to it', async () => {
    await a.put('n/.acl', rules(`${A}n/`, ANN))
    const r = await go(job({ source: `${A}n/x.txt` }))
    expect(r).toMatchObject({ copied: 1, complete: true })
    expect(b.log.filter((l) => !l.includes('data-kitchen-check'))).toEqual(['PUT in/x.txt'])
    expect(await b.text('in/x.txt')).toBe('x')
  })
  it('puts rules in before the content, so nobody else can ever read it', async () => {
    await a.put('n/.acl', rules(`${A}n/`, ANN))
    await a.put('n/x.txt.acl', rules(`${A}n/x.txt`, ANN))
    await b.put('in/.acl', rules(`${B}in/`, BOB, PUBLIC))
    const p = await look()
    expect(p.wider).toEqual([])
    expect(p.rules.copied).toBe(2)
    const seen: number[] = []
    b.hook = async () => { seen.push(await b.stranger('in/n/x.txt'), await b.stranger('in/n/sub/y.ttl')) }
    expect((await runCopy(p, { checks, signal: live() })).complete).toBe(true)
    expect(seen).not.toContain(200)
    const at = (x: string) => b.log.indexOf(`PUT in/n/${x}`)
    expect(at('.acl')).toBeLessThan(at('sub/y.ttl'))
    expect(at('x.txt.acl')).toBeLessThan(at('x.txt'))
    expect(await b.stranger('in/keep.txt')).toBe(200)
  })
  it('refuses rules that name people in a file that is different in the target', async () => {
    const team = 'acl:agentGroup <people.ttl#team>'
    await a.put('n/people.ttl', ttl(`<#team> <http://www.w3.org/2006/vcard/ns#hasMember> <${ANN}>.`))
    await a.put('n/x.txt.acl', rules(`${A}n/x.txt`, ANN, team))
    await b.put('in/n/people.ttl', ttl('<#team> <http://www.w3.org/2006/vcard/ns#hasMember> <https://eve.example/#me>.'))
    const p = await look()
    expect(p.problems.map((x) => x.path).sort()).toEqual(['x.txt', 'x.txt.acl'])
    expect(p.problems[0].reason).toMatch(/people\.ttl/)
    const r = await runCopy(p, { checks, signal: live() })
    expect(r.complete).toBe(false)
    expect(await b.status('in/n/x.txt')).toBe(404)
    expect(await b.text('in/n/people.ttl')).toContain('eve.example')
  })
})

describe('what the person agreed to', () => {
  it('lists what more people could read, and copies it only then', async () => {
    await b.put('in/.acl', rules(`${B}in/`, BOB, PUBLIC))
    const p = await look()
    expect(p.wider.map((w) => `${w.path}: ${w.who}`).sort()).toEqual(['pic.png: everyone', 'sub/y.ttl: everyone', 'x.txt: everyone'])
    expect((await runCopy(p, { checks, signal: live() })).complete).toBe(true)
  })
  it('stops when the target was opened after the check', async () => {
    const p = await look()
    await b.put('in/.acl', rules(`${B}in/`, BOB, PUBLIC))
    await expect(runCopy(p, { checks, signal: live() })).rejects.toThrow(/could now be read by everyone/)
    expect(b.log.filter((l) => !l.endsWith('/'))).toEqual([])
  })
  it('says when replaced rules would open what is already in the target', async () => {
    await a.put('n/.acl', rules(`${A}n/`, ANN, PUBLIC))
    await b.put('in/n/private.txt', text('p'))
    await b.put('in/n/.acl', rules(`${B}in/n/`, BOB))
    expect((await look()).wider).toEqual([])
    expect((await look(job({ conflicts: 'overwrite' }))).wider).toEqual([{ path: '.acl', who: 'everyone' }])
  })
  it('stops before a file that was changed or added in the target after the check', async () => {
    await b.put('in/n/x.txt', text('old'))
    const j = job({ conflicts: 'overwrite' })
    const p = await look(j)
    await b.put('in/n/x.txt', text('edited'))
    const e = await runCopy(p, { checks, signal: live() }).catch((e) => e)
    expect(e).toBeInstanceOf(Stopped)
    expect(e.message).toMatch(/^X\.txt|x\.txt/i)
    expect(await b.text('in/n/x.txt')).toBe('edited')

    const q = await look(j)
    await b.put('in/n/sub/y.ttl', ttl('<#new> <http://ex/p> 1.'))
    await runCopy(q, { checks, signal: live() }).catch(() => {})
    expect(await b.text('in/n/sub/y.ttl')).toContain('#new')
  })
  it('keeps a file that is edited at the very moment of replacing', async () => {
    await b.put('in/n/x.txt', text('old'))
    const p = await look(job({ conflicts: 'overwrite' }))
    let edited = false
    b.hook = async (m, u) => { if (m === 'PUT' && u.endsWith('x.txt') && !edited) { edited = true; await b.put('in/n/x.txt', text('edited')) } }
    const r = await runCopy(p, { checks, signal: live() })
    expect(r.problems).toEqual([{ path: 'x.txt', reason: expect.stringMatching(/changed in the target/) }])
    expect(await b.text('in/n/x.txt')).toBe('edited')
  })
})

describe('removing the originals', () => {
  it('removes what is safely in the target; the folder itself stays', async () => {
    await go()
    const r = await remove()
    expect(r.stayed).toEqual([])
    expect(r.removed.sort()).toEqual(['pic.png', 'sub/y.ttl', 'x.txt'])
    expect(await a.status('n/sub/')).toBe(404)
    expect(await a.status('n/')).toBe(200)
  })
  it('counts the originals while it removes them', async () => {
    await go()
    const seen: string[] = []
    await removeOriginals(job(), { pairs, signal: live(), onProgress: (p) => { if (p.step === 'removing') seen.push(`${p.done} of ${p.total}`) } })
    expect([...new Set(seen)]).toEqual(['1 of 3', '2 of 3', '3 of 3'])
  })
  it('keeps an original that changed since it was copied', async () => {
    await go()
    await a.put('n/x.txt', text('newer'))
    const r = await remove()
    expect(r.stayed).toEqual([{ path: 'x.txt', reason: expect.stringMatching(/another version/) }])
    expect(await a.text('n/x.txt')).toBe('newer')
    expect(await a.status('n/pic.png')).toBe(404)
  })
  it('keeps an original that changes while the originals are removed', async () => {
    await go()
    let edited = false
    a.hook = async (m, u) => { if (m === 'DELETE' && !u.includes('check') && !edited) { edited = true; await a.put('n/x.txt', text('newer')) } }
    expect((await remove()).stayed.map((s) => s.path)).toContain('x.txt')
    expect(await a.text('n/x.txt')).toBe('newer')
  })
  it('deletes nothing after a partial failure', async () => {
    b.hook = (m, u) => (m === 'PUT' && u.endsWith('pic.png') ? new Response('full', { status: 507 }) : undefined)
    const r = await go()
    expect(r.complete).toBe(false)
    expect(r.problems).toEqual([{ path: 'pic.png', reason: expect.stringContaining('507') }])
    b.hook = undefined
    const x = await remove()
    expect(x.removed).toEqual([])
    expect(x.stayed.map((s) => s.path)).toEqual(['pic.png'])
    expect(a.log.filter((l) => !l.includes('check'))).toEqual([])
    expect(b.log.filter((l) => l.endsWith('pic.png')).length).toBe(1) // only the failed one
  })
  it('deletes nothing when a copy has disappeared or a new original has come', async () => {
    await go()
    await b.del('in/n/x.txt')
    expect((await remove()).removed).toEqual([])
    await go()
    await a.put('n/new.txt', text('new'))
    expect(await remove()).toMatchObject({ removed: [], stayed: [{ path: 'new.txt' }] })
    expect(a.log.filter((l) => !l.includes('check'))).toEqual([])
  })
  it('leaves a private folder private when something new is put into it meanwhile', async () => {
    await a.put('n/.acl', rules(`${A}n/`, ANN, PUBLIC))
    await a.put('n/sub/.acl', rules(`${A}n/sub/`, ANN))
    await go()
    let added = false
    a.hook = async (m, u) => { if (m === 'DELETE' && !u.includes('check') && !added) { added = true; await a.put('n/sub/new.txt', text('secret')) } }
    const r = await remove()
    expect(r.stayed).toEqual([{ path: 'sub/', reason: expect.stringMatching(/new is in it/) }])
    expect(await a.stranger('n/sub/new.txt')).toBe(401)
  })
  it('keeps an original whose copy was changed since', async () => {
    await go()
    await b.put('in/n/x.txt', text('edited copy'))
    const r = await remove()
    expect(r.stayed).toEqual([{ path: 'x.txt', reason: expect.stringMatching(/another version/) }])
    expect([await a.text('n/x.txt'), await b.text('in/n/x.txt')]).toEqual(['x', 'edited copy'])
  })
  it.each(['changed', 'deleted'])('keeps an original whose copy is %s while the originals are removed', async (how) => {
    await go()
    let once = false
    a.hook = async (m, u) => { if (m === 'DELETE' && !u.includes('check') && !u.endsWith('x.txt') && !once) { once = true; await (how === 'deleted' ? b.del('in/n/x.txt') : b.put('in/n/x.txt', text('edited'))) } }
    const r = await remove()
    expect(once).toBe(true)
    expect(r.stayed).toEqual([{ path: 'x.txt', reason: expect.stringMatching(/copy was changed/) }])
    expect(await a.text('n/x.txt')).toBe('x')
  })
  it('never takes the original for its copy when a pod has two addresses', async () => {
    const alias = 'https://proxy.example/other/'
    const to = { webId: BOB, fetch: ((u, i) => a.login.fetch(String(u).replace(alias, A), i)) as Side['login']['fetch'] }
    const j = job({ into: alias, to })
    await expect(remove(j)).rejects.toThrow(/same folder/)
    await expect(go(j)).rejects.toThrow(/same folder/)
    await expect(remove(job({ source: `${A}n/x.txt`, into: `${alias}n/`, to }))).rejects.toThrow(/same folder/)
    expect(await a.text('n/x.txt')).toBe('x')
    expect(await a.text('n/')).not.toContain('data-kitchen-check')
  })
  it('says when the source has no strong versions', async () => {
    const weak = a.login.fetch
    a.login = { webId: ANN, fetch: async (i, n) => { const r = await weak(i, n); const h = new Headers(r.headers); if (h.has('etag')) h.set('etag', `W/${h.get('etag')}`); return new Response(n?.method === 'HEAD' ? null : await r.arrayBuffer(), { status: r.status, headers: h }) } }
    expect((await go()).strongVersions).toBe(false)
  })
})

describe('interruptions', () => {
  it('cancelled halfway: the next run completes it', async () => {
    const stop = new AbortController()
    const p = await look()
    b.hook = (m, u) => { if (m === 'PUT' && !u.endsWith('/')) stop.abort() }
    await expect(runCopy(p, { checks, signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    b.hook = undefined
    expect((await go()).complete).toBe(true)
  })
  it('logged out in the middle: never goes on as a stranger', async () => {
    const p = await look()
    a.hook = (m, u) => { if (m === 'GET' && u.endsWith('x.txt')) a.loggedIn = false }
    const r = await runCopy(p, { checks, signal: live() })
    expect(r.complete).toBe(false)
    expect(r.problems.some((x) => /Log in again/.test(x.reason))).toBe(true)
    await expect(look()).rejects.toThrow(LoggedOut)
  })
})

describe('the check file', () => {
  const makes = (m: string, u: string) => m === 'PUT' && u.includes('data-kitchen-check')
  it('is announced, and never counts as a file of the person', async () => {
    await b.put('in/n/x.txt', text('x'))
    await a.put(`n/${CHECK}`, text(''))
    const p = await look()
    expect(p.checkFile).toBe(true)
    expect(JSON.stringify([p.add, p.same, p.kept, p.problems])).not.toContain('check')
    const r = await runCopy(p, { checks, signal: live() })
    expect(r).toMatchObject({ copied: 2, same: 1, complete: true, apart: true })
    expect(await b.status(`in/n/${CHECK}`)).toBe(404)
    expect((await remove()).removed.sort()).toEqual(['pic.png', 'sub/y.ttl', 'x.txt'])
    expect(await a.status(`n/${CHECK}`)).toBe(200)
    expect((await look(job({ into: `${B}new/` }))).checkFile).toBe(false)
  })
  it('refused by the target: the copy goes on, the originals cannot be removed', async () => {
    await b.put('in/n/x.txt', text('x'))
    b.hook = (m, u) => (makes(m, u) ? new Response(null, { status: 403 }) : undefined)
    expect(await go()).toMatchObject({ copied: 2, complete: true, apart: false })
    await expect(remove()).rejects.toThrow(/not certain/)
    expect(await a.status('n/x.txt')).toBe(200)
    expect(await db.all('checks')).toEqual([])
  })
  it('left behind when the app ended: exactly this file is removed later', async () => {
    await b.put('in/n/x.txt', text('x'))
    await b.put(`in/n/${CHECK}`, text(''))
    b.hook = (m, u) => { if (m === 'DELETE' && u.includes('check')) throw new TypeError('gone') }
    await expect(go()).rejects.toThrow(/could not be removed/)
    const [left] = await db.all<{ url: string; webId: string }>('checks')
    expect(left.webId).toBe(BOB)
    const as = () => b.login
    await checks.sweep(as) // still not possible
    expect(await db.all('checks')).toHaveLength(1)
    b.hook = undefined
    await new Checks(db, async () => false).sweep(as) // another window is using it
    expect(await b.status(left.url.slice(B.length))).toBe(200)
    await checks.sweep(as)
    expect(await b.status(left.url.slice(B.length))).toBe(404)
    expect(await b.status(`in/n/${CHECK}`)).toBe(200)
    expect(await db.all('checks')).toEqual([])
  })
  it('is left alone when somebody wrote something into it', async () => {
    await b.put(`in/${CHECK}`, text('mine now'))
    await db.put('checks', `${B}in/${CHECK}`, { url: `${B}in/${CHECK}`, webId: BOB })
    await checks.sweep(() => b.login)
    expect(await b.text(`in/${CHECK}`)).toBe('mine now')
  })
  it('is remembered before it is made, and removed after a cancel', async () => {
    await b.put('in/n/x.txt', text('x'))
    const p = await look()
    const stop = new AbortController()
    let known = 0
    b.hook = async (m, u) => { if (makes(m, u)) known = (await db.all('checks')).length }
    a.hook = (_, u) => { if (u.includes('check')) stop.abort() }
    await expect(runCopy(p, { checks, signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(known).toBe(1)
    expect(await db.all('checks')).toEqual([])
    expect(await b.text('in/n/')).not.toContain('check')
  })
})
