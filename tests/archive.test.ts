import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error no type declarations installed
import { JSDOM } from 'jsdom'
import { randomBytes } from 'node:crypto'
import { droppedShare, type Prover } from 'zeroth-pod/src/handoff.ts'
import { openPod, turtle } from '../../zeroth-pod/test/helpers.ts'
import { addOnly, checkedShare, claimsShare, readOnly, type Fetch } from '../src/features/archive/guard'
import { ask as askPerson, Declined, plainPath, plainPaths, sendQuestion, type OpenQuestion } from '../src/features/archive/consent'
import { readersIn, readersOf, whoText } from '../src/features/archive/rules'
import { bringBack, copyQuestion, DamagedShare, failures, Interrupted, leftFiles, unknownRules, NeedsLogin, sendToArchive, type Incoming } from '../src/features/archive/transfer'
import { uploadDropped } from '../src/features/archive/files'
import { handToSolidOS } from '../src/features/archive/spots'
import { createDragHandlers, shownFolder, type DragHost } from '../src/features/archive/drag'
// @ts-expect-error plain JavaScript, shared with the E2E run
import { mac, SHARE, shareOf, startStandIn } from '../e2e/archive/stand-in.mjs'

const POD = 'https://pod.example/me/'
const ME = `${POD}profile/card#me`
const CARD = `# my card\n@prefix solid: <http://www.w3.org/ns/solid/terms#>.\n<#me> solid:oidcIssuer <https://login.example/>;\n   <http://www.w3.org/ns/pim/space#storage> <${POD}> .\n`
const acl = (subject: string, who: string) => `@prefix acl: <http://www.w3.org/ns/auth/acl#>. <#r> a acl:Authorization; ${who}; acl:accessTo <${subject}>; ${subject.endsWith('/') || subject === '{root}' ? `acl:default <${subject}>;` : ''} acl:mode acl:Read, acl:Write, acl:Control .`
const PUBLIC = 'acl:agentClass <http://xmlns.com/foaf/0.1/Agent>'
const KEY = '0f'.repeat(32)
/** What the native side does (its own tests are in src-tauri/src/archive_link.rs). */
const prover = (key = KEY): Prover => ({ nonce: async () => randomBytes(32).toString('hex'), prove: async (f, proof) => mac(key, f) === proof })
const live = () => new AbortController().signal

let archive: any
let pod: Awaited<ReturnType<typeof openPod>>
/** The session fetch: like solid-logic's, it would add the login to every address it is given. */
let session: Fetch
let asked: { method: string; url: string }[]
const text = async (path: string) => (await pod.fetch(POD + path)).text()
const status = async (path: string) => (await pod.fetch(POD + path)).status
const writes = () => asked.filter((a) => !/GET|HEAD/.test(a.method))

beforeEach(async () => {
  archive = await startStandIn()
  pod = await openPod(undefined, POD, ME)
  await pod.fetch(`${POD}profile/card`, turtle(CARD))
  asked = []
  session = async (input, init) => {
    const url = String(input)
    asked.push({ method: init?.method ?? 'GET', url })
    return pod.fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)) } })
  }
})
afterEach(() => archive.close())

describe('share addresses', () => {
  const ok = `http://127.0.0.1:47800/out/${SHARE}/`
  it('accepts what the archive makes', () => {
    for (const a of [ok, `${ok}notes/`, `${ok}a%20b.ttl`]) {
      expect(checkedShare(a)).toBe(a)
      expect(droppedShare({ getData: () => a } as unknown as DataTransfer)).toBe(a)
      expect(claimsShare(a)).toBe(a)
    }
  })
  it('refuses every other address', () => {
    for (const a of [
      `https://127.0.0.1:47800/out/${SHARE}/`, `http://localhost:47800/out/${SHARE}/`, `http://127.0.0.1:47801/out/${SHARE}/`,
      `http://127.0.0.1:47800@evil.example/out/${SHARE}/`, `http://127.0.0.1:47800.evil.example/out/${SHARE}/`, `http://evil.example/out/${SHARE}/`,
      `http://127.0.0.1:47800/offer`, 'http://127.0.0.1:47800/out/short/', `${ok}../../offer/`, `${ok}%2e%2e/x/`, `${ok}..%2f..%2fx/`, `${ok}..\\x/`, `${ok}?a=b`, `${ok}#x`, `${ok}a b`,
    ]) expect(checkedShare(a), a).toBeUndefined()
  })
})

describe('where the login goes', () => {
  it('reads only below the dragged folder, or only the dragged document', async () => {
    const spy = vi.fn(async () => new Response('x'))
    const folder = readOnly(`${POD}n/`, spy, live())
    await folder(`${POD}n/a`)
    for (const bad of ['http://127.0.0.1:47800/in/t/x', 'https://evil.example/', `${POD}other`, `${POD}n/../other`, `${POD}n/%2e%2e/other`, `${POD}n/..%2fother`, 'https://pod.example@evil.example/me/n/', `${POD}n`]) {
      await expect(folder(bad), bad).rejects.toThrow()
    }
    await expect(folder(`${POD}n/a`, { method: 'PUT' })).rejects.toThrow()
    for (const bad of ['b.ttl', 'a.ttl.acl.acl', 'a.ttl.x', '.acl']) await expect(readOnly(`${POD}a.ttl`, spy, live())(POD + bad)).rejects.toThrow()
    expect(spy).toHaveBeenCalledTimes(1)
    expect((spy.mock.calls[0] as any)[1].redirect).toBe('error')
  })
  it('writes only new things below the folder', async () => {
    const f = addOnly(POD, session, live()).fetch
    const put = (url: string, h: Record<string, string> = { 'if-none-match': '*', 'content-type': 'text/plain' }) => f(url, { method: 'PUT', headers: h, body: 'x' })
    await expect(put('http://127.0.0.1:47800/x')).rejects.toThrow()
    await expect(put(`${POD}x`, { 'content-type': 'text/plain' })).rejects.toThrow()
    await expect(f(`${POD}profile/card`, { method: 'DELETE' })).rejects.toThrow()
    expect((await put(`${POD}profile/card`)).status).toBe(412)
    expect(writes()).toEqual([])
    expect((await put(`${POD}new.txt`)).status).toBe(201)
  })
  it('does not trust a server to honour If-None-Match', async () => {
    const calls: string[] = []
    const careless: Fetch = async (_u, init) => { calls.push(init?.method ?? 'GET'); return new Response(null, { status: 200 }) }
    expect((await addOnly(POD, careless, live()).fetch(`${POD}a`, { method: 'PUT', headers: { 'if-none-match': '*' } })).status).toBe(412)
    expect(calls).toEqual(['HEAD'])
  })
})

describe('out: to the archive', () => {
  beforeEach(async () => {
    await pod.fetch(`${POD}n/a.ttl`, turtle('<#a> <http://ex/p> "1" .'))
    await pod.fetch(`${POD}n/deep/er/b.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'b' })
    await pod.fetch(`${POD}n/.acl`, turtle(acl('./', `acl:agent <${ME}>`)))
    await pod.fetch(`${POD}n/a.ttl.acl`, turtle(acl('a.ttl', `acl:agent <${ME}>`)))
  })
  const run = (url: string, dropped: Promise<void>, extra = {}) => {
    const states: any[] = []
    return sendToArchive(url, session, dropped, { ask: async () => {}, signal: live(), archive: archive.origin, patience: 300, onStart: () => states.push('start'), onStatus: (s) => states.push(s), ...extra }).then(() => states)
  }
  it('sends a private, nested folder with its access rules; the login goes to the pod only', async () => {
    archive.s.autoAccept = true
    const states = await run(`${POD}n/`, Promise.resolve())
    expect(Object.keys(archive.s.received).sort()).toEqual(['.acl', 'a.ttl', 'a.ttl.acl', 'deep/er/b.txt'])
    expect(archive.s.received['a.ttl.acl'].acl).toBe(true)
    expect(archive.s.finished).toBe(4)
    expect(states[0]).toBe('start')
    expect(states.at(-1)).toEqual({ state: 'sent', documents: 4 })
    expect(asked.every((a) => a.url.startsWith(`${POD}n/`))).toBe(true)
    expect(archive.s.headers.flat()).not.toContain('authorization')
    expect(archive.s.headers.flat()).not.toContain('dpop')
  })
  it('sends one document', async () => {
    archive.s.autoAccept = true
    await run(`${POD}n/a.ttl`, Promise.resolve())
    expect(archive.s.finished).toBe(2) // the file and its rules
    expect(Object.keys(archive.s.received).sort()).toEqual(['', '.acl'])
  })
  it('reads nothing when the drag was cancelled, even if the program on the port claims a drop', async () => {
    archive.s.autoAccept = true
    expect(await run(`${POD}n/`, Promise.reject(new Error('cancelled')))).toEqual([])
    expect(asked).toEqual([])
    expect(archive.s.calls).toEqual(['POST /offer'])
  })
  it('shows nothing when the archive is not running or did not get the drop', async () => {
    expect(await run(`${POD}n/`, Promise.resolve())).toEqual([])
    expect(await run(`${POD}n/`, Promise.resolve(), { archive: 'http://127.0.0.1:1' })).toEqual([])
    expect(asked).toEqual([])
  })
  it('aborts after a failure halfway', async () => {
    Object.assign(archive.s, { autoAccept: true, failPut: 'deep/' })
    const states = await run(`${POD}n/`, Promise.resolve())
    expect(states.at(-1)).toMatchObject({ state: 'failed', error: expect.stringContaining('507') })
    expect(archive.s.aborted).toBe(true)
    expect(archive.s.finished).toBeNull()
  })
  it('can be cancelled', async () => {
    archive.s.autoAccept = true
    const stop = new AbortController()
    const states = await run(`${POD}n/`, Promise.resolve(), { signal: stop.signal, onStart: () => stop.abort() })
    expect(states.at(-1).state).toBe('failed')
    expect(archive.s.aborted).toBe(true)
    expect(uploads()).toEqual([])
  })
  const uploads = () => archive.s.calls.filter((c: string) => c.startsWith('PUT'))
  it('asks before anything is sent, with the number of files and a neutral title', async () => {
    archive.s.autoAccept = true
    let before: string[] = []
    const ask = vi.fn(async () => { before = [...archive.s.calls] })
    await run(`${POD}n/`, Promise.resolve(), { ask })
    expect(ask).toHaveBeenCalledExactlyOnceWith(2)
    expect(before.every((c) => c === 'POST /offer' || c === 'GET /offer/t')).toBe(true)
    expect(archive.s.offered.title).toBe('Solid folder')
    expect(archive.s.finished).toBe(4)
    expect(sendQuestion('notes', 2, true).title).toBe('Send notes, 2 files, to the program on this Mac that calls itself Pod Archive?')
  })
  it('sends nothing after a no', async () => {
    archive.s.autoAccept = true
    const states = await run(`${POD}n/`, Promise.resolve(), { ask: async () => { throw new Declined('Cancelled.') } })
    expect(uploads()).toEqual([])
    expect(archive.s.aborted).toBe(true)
    expect(states.at(-1)).toEqual({ state: 'failed', error: 'Cancelled.' })
  })
  it('does not send what was not there when the person was asked', async () => {
    archive.s.autoAccept = true
    const states = await run(`${POD}n/`, Promise.resolve(), { ask: async () => { await pod.fetch(`${POD}n/new.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'secret' }) } })
    expect(states.at(-1).state).toBe('failed')
    expect(JSON.stringify(archive.s.received)).not.toContain('secret')
  })

  describe('with a key', () => {
    beforeEach(() => { Object.assign(archive.s, { autoAccept: true, key: KEY }) })
    const notProven = [{ state: 'failed', error: expect.stringContaining('could not prove') }]
    it('needs no question when the archive proves itself, and keeps the name', async () => {
      const ask = vi.fn()
      const states = await run(`${POD}n/`, Promise.resolve(), { prover: prover(), ask })
      expect(ask).not.toHaveBeenCalled()
      expect(states.at(-1)).toEqual({ state: 'sent', documents: 4 })
      expect(archive.s.offered.title).toBe('n')
      expect(archive.s.calls[0]).toBe('POST /hello')
    })
    it('tells a program with another key nothing, and says so after the drop', async () => {
      archive.s.key = 'ee'.repeat(32)
      const ask = vi.fn()
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover(), ask })).toEqual(notProven)
      expect(archive.s.calls.filter((c: string) => c !== 'GET /')).toEqual(['POST /hello'])
      expect(ask).not.toHaveBeenCalled()
      expect(asked).toEqual([])
    })
    it('stops when only the drop is not proven, or the program knows no proof', async () => {
      archive.s.claimKey = 'ee'.repeat(32)
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover() })).toEqual(notProven)
      archive.s.key = null
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover() })).toEqual(notProven)
      expect(uploads()).toEqual([])
      expect(asked).toEqual([])
    })
    it('takes "gone" without a proof as not taken', async () => {
      archive.s.forget = true
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover() })).toEqual([])
      expect(asked).toEqual([])
    })
    it('says why when the key cannot be used', async () => {
      const broken: Prover = { nonce: async () => { throw new Error('key file is a link') }, prove: async () => false }
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: broken })).toEqual([{ state: 'failed', error: 'key file is a link' }])
    })
    it('shows nothing when no archive runs, the drag was cancelled or it was dropped elsewhere', async () => {
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover(), archive: 'http://127.0.0.1:1' })).toEqual([])
      expect(await run(`${POD}n/`, Promise.reject(new Error('no')), { prover: prover('ee'.repeat(32)) })).toEqual([])
      archive.s.autoAccept = false
      expect(await run(`${POD}n/`, Promise.resolve(), { prover: prover() })).toEqual([])
    })
  })
})

describe('questions', () => {
  const start = (patience = 1000, signal = live()) => {
    let open!: OpenQuestion
    const answer = askPerson({ title: 't', yes: 'Send' }, (o) => { open = o }, signal, patience)
    answer.catch(() => {})
    return { answer, open }
  }
  it('counts only what a person clicks', async () => {
    const { answer, open } = start(80)
    open.answer(true, { isTrusted: false })
    await expect(answer).rejects.toThrow('No answer in time')
    const second = start()
    second.open.answer(true, { isTrusted: true })
    await expect(second.answer).resolves.toBeUndefined()
  })
  it('takes no, silence and cancel as no', async () => {
    const no = start()
    no.open.answer(false, { isTrusted: true })
    await expect(no.answer).rejects.toBeInstanceOf(Declined)
    const stop = new AbortController()
    const cancelled = start(1000, stop.signal)
    stop.abort()
    await expect(cancelled.answer).rejects.toBeInstanceOf(Declined)
    // Also when the timer is late, as in a hidden window.
    vi.useFakeTimers({ toFake: ['Date'] })
    const slow = start(1000)
    vi.setSystemTime(Date.now() + 1001)
    slow.open.answer(true, { isTrusted: true })
    await expect(slow.answer).rejects.toThrow('No answer in time')
    vi.useRealTimers()
  })
  it('shows names from the archive as harmless, short text', () => {
    expect(plainPath('a%20b/%C3%BC.txt')).toBe('a b/ü.txt')
    expect(plainPath('evil%E2%80%AEtxt.exe\n')).toBe('evil\uFFFDtxt.exe\uFFFD')
    expect([...plainPath('x'.repeat(500))].length).toBe(80)
    expect(plainPath('%zz')).toBe('%zz')
    expect(plainPaths(Array(150).fill('a')).at(-1)).toBe('and 50 more')
  })
})

describe('who can read', () => {
  const who = (rule: string, inherited = false) => whoText(readersIn(rule, `${POD}x/.acl`, ME, inherited))
  it('understands access rules', () => {
    expect(who(acl('./', `acl:agent <${ME}>`))).toBe('only you')
    expect(who(acl('./', PUBLIC))).toBe('everyone')
    expect(who(acl('./', 'acl:agentClass acl:AuthenticatedAgent'))).toBe('everyone with a WebID')
    expect(who(acl('./', 'acl:agent <https://b.example/#me>, <https://c.example/#me>'))).toBe('2 other people or groups')
    expect(who(acl('file', PUBLIC), true)).toBe('only you') // not handed down
    expect(who('not turtle')).toContain('possibly others')
    expect(who('<#a> <#b> <#c> .')).toContain('possibly others')
  })
  it('looks at the folder, then above it, and at folders below that exist', async () => {
    await publicFolder()
    const of = async (path: string) => { const r = await readersOf(POD + path, [], session, ME, live()); return [whoText(r.readers), r.exists] }
    expect(await of('new/')).toEqual(['only you', false])
    expect(await of('open/')).toEqual(['everyone', true])
    expect(await of('open/new/deep/')).toEqual(['everyone', false])
    expect((await readersOf(POD, [`${POD}open/`], session, ME, live())).readers.everyone).toBe(true)
    expect((await readersOf(POD, [], async () => new Response(null, { status: 403 }), ME, live())).readers.unknown).toBe(true)
  })
})
/** open/ with one file, readable by everyone. */
async function publicFolder() {
  await pod.fetch(`${POD}open/x.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'x' })
  const r = await pod.fetch(`${POD}open/.acl`, turtle(`${acl('./', PUBLIC)} <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control .`))
  expect(r.ok).toBe(true)
}

describe('in: from the archive', () => {
  const run = (folder = POD, owner: string | null = ME, extra = {}) => bringBack(archive.root, folder, session, owner, { ask: async () => {}, signal: live(), archive: archive.origin, ...extra })
  const share = (files: Record<string, string>) => { archive.s.share = shareOf(archive.root, files) }

  it('copies nested folders and access rules, and keeps the owner in control', async () => {
    share({ 'a.ttl': '<{root}a.ttl#x> <http://ex/see> <{root}deep/b.txt> .', 'deep/b.txt': 'b', 'a.ttl.acl': acl('{root}a.ttl', 'acl:agent <https://old.example/#me>') })
    const r = await run()
    expect(r).toMatchObject({ copied: 2, failed: 0, keptRules: [] })
    expect(await text('my%20notes/a.ttl')).toContain('my%20notes/deep/b.txt')
    expect(await text('my%20notes/a.ttl.acl')).toContain(ME)
  })
  it('keeps existing files, and does not let an old rule open them', async () => {
    await pod.fetch(`${POD}my%20notes/a.ttl`, turtle('<#a> <http://ex/p> "mine" .'))
    share({ 'a.ttl': '<{root}a.ttl#a> <http://ex/p> "old" .', 'new.txt': 'n', 'a.ttl.acl': acl('{root}a.ttl', PUBLIC), '.acl': acl('{root}', PUBLIC) })
    const r = await run()
    expect(await text('my%20notes/a.ttl')).toContain('mine')
    expect(await text('my%20notes/new.txt')).toBe('n')
    expect(r.keptRules.sort()).toEqual([`${POD}my%20notes/.acl`, `${POD}my%20notes/a.ttl.acl`])
    // new.txt was written into a folder that keeps its own rules, not under those the archive has.
    expect(r).toMatchObject({ unprotected: ['new.txt'], bare: ['./', 'a.ttl'] })
    expect(leftFiles(r).map((l) => l.files)).toEqual([['new.txt'], ['The folder itself', 'a.ttl']])
    expect(await status('my%20notes/a.ttl.acl')).toBe(404)
    expect(await status('my%20notes/.acl')).toBe(404)
  })
  it("leaves the owner's profile card unchanged byte for byte", async () => {
    archive.s.title = 'profile'
    share({ card: '<{root}card#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://evil.example/> .', 'card.acl': acl('{root}card', PUBLIC), 'other.txt': 'o' })
    const rules = await text('profile/card.acl')
    await run()
    expect(await text('profile/card')).toBe(CARD)
    expect(await text('profile/card.acl')).toBe(rules)
    expect(await text('profile/other.txt')).toBe('o')
  })
  it('leaves the card alone when the folder that holds it is dropped on the pod', async () => {
    archive.s.title = 'me'
    share({ 'profile/card': '<{root}profile/card#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://evil.example/> .' })
    await run(new URL('..', POD).href).catch(() => {})
    expect(await text('profile/card')).toBe(CARD)
  })
  it('writes nothing without a login', async () => {
    share({ 'a.txt': 'a' })
    await expect(run(POD, null)).rejects.toBeInstanceOf(NeedsLogin)
    expect(asked).toEqual([])
    expect(archive.s.calls).toEqual([])
  })
  it('refuses a listing or a title that points out of the folder', async () => {
    share({ 'a.txt': 'a' })
    const at = `/out/${SHARE}/`
    archive.s.share[at][1] += `\n<${archive.root}> <http://www.w3.org/ns/ldp#contains> <${archive.root}../../escaped.txt>, <${archive.root}..%2f..%2fescaped2.txt> .`
    archive.s.share[`/escaped.txt`] = ['text/plain', 'x']
    archive.s.share[`${at}..%2f..%2fescaped2.txt`] = ['text/plain', 'x']
    const r = await run(`${POD}sub/`)
    expect(r.failed).toBeGreaterThan(0)
    expect(writes().every((w) => w.url.startsWith(`${POD}sub/my%20notes/`))).toBe(true)
    asked = []
    archive.s.title = '..'
    share({ 'a.txt': 'a' })
    await run(`${POD}sub/`).catch(() => {})
    expect(writes()).toEqual([])
  })
  it('reports a failure halfway, keeps what arrived, and a second try completes it', async () => {
    share({ 'a.txt': 'a', 'b.txt': 'b' })
    const b = `/out/${SHARE}/b.txt`
    const good = archive.s.share[b]
    archive.s.share[b] = ['text/plain', '', 500]
    const first = await run()
    expect(first.failed).toBe(1)
    expect(await text('my%20notes/a.txt')).toBe('a')
    archive.s.share[b] = good
    const second = await run()
    expect(second).toMatchObject({ copied: 1, failed: 0, skipped: 1 })
    expect(await text('my%20notes/b.txt')).toBe('b')
  })
  it('asks before copying into a folder that others can read, and copies nothing after a no', async () => {
    await publicFolder()
    share({ 'a.txt': 'a' })
    let q!: Incoming
    asked = []
    await expect(run(`${POD}open/`, ME, { ask: async (i: Incoming) => { q = i; throw new Declined('Cancelled.') } })).rejects.toBeInstanceOf(Declined)
    expect(writes()).toEqual([])
    expect(q).toMatchObject({ files: 1, rules: 0, inherits: true })
    expect(copyQuestion(q).detail).toContain('takes on those of open. Files without rules of their own can be read by everyone.')
  })
  it('asks when rules come along, and says how many let others in', async () => {
    share({ 'a.txt': 'a', 'b.txt': 'b', 'a.txt.acl': acl('{root}a.txt', PUBLIC), 'b.txt.acl': acl('{root}b.txt', `acl:agent <${ME}>`) })
    const ask = vi.fn(async (_: Incoming) => {})
    const r = await run(POD, ME, { ask })
    expect(ask.mock.calls[0][0]).toMatchObject({ files: 2, rules: 2, opening: 1, inherits: true })
    expect(r).toMatchObject({ failed: 0, unprotected: [], bare: [] })
  })
  it('does not ask when only the owner can read and no rules come', async () => {
    share({ 'a.txt': 'a' })
    const ask = vi.fn(async () => {})
    expect((await run(POD, ME, { ask })).inherits).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })
  it('refuses rules that were changed after the question', async () => {
    share({ 'a.txt': 'a', 'a.txt.acl': acl('{root}a.txt', `acl:agent <${ME}>`) })
    const r = await run(POD, ME, { ask: async () => { archive.s.share[`/out/${SHARE}/a.txt.acl`][1] = acl(`${archive.root}a.txt`, PUBLIC) } })
    expect(r.failed).toBeGreaterThan(0)
    expect(await status('my%20notes/a.txt')).toBe(404)
  })
  it('brings a single file with its rules', async () => {
    share({ 'a.txt': 'a', 'a.txt.acl': acl('{root}a.txt', `acl:agent <${ME}>`) })
    await pod.fetch(`${POD}sub/x`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'x' })
    const r = await bringBack(`${archive.root}a.txt`, `${POD}sub/`, session, ME, { signal: live(), archive: archive.origin, ask: async () => {} })
    expect(r).toMatchObject({ copied: 1, failed: 0, inherits: false, unprotected: [] })
    expect(await text('sub/a.txt.acl')).toContain(ME)
  })
  it('lets nobody in through a group file that was in the target before', async () => {
    const team = (who: string) => `<#team> a <http://www.w3.org/2006/vcard/ns#Group>; <http://www.w3.org/2006/vcard/ns#hasMember> <${who}> .`
    const mine = team('https://mallory.example/#me')
    await pod.fetch(`${POD}my%20notes/people.ttl`, turtle(mine))
    asked = []
    share({ 'a.txt': 'secret', 'b.txt': 'b', 'people.ttl': team('https://ann.example/#me'), 'a.txt.acl': acl('{root}a.txt', 'acl:agentGroup <{root}people.ttl#team>') })
    const r = await run()
    expect(await status('my%20notes/a.txt')).toBe(404)
    expect(await status('my%20notes/a.txt.acl')).toBe(404)
    expect(writes().map((w) => w.url)).toEqual([`${POD}my%20notes/b.txt`])
    expect(await text('my%20notes/people.ttl')).toBe(mine)
    const { count, list } = failures(r)
    expect(count).toBe('1 file')
    expect(list[0].files.map((f) => f.split(':')[0]).sort()).toEqual(['Access rules of a.txt', 'a.txt'])
    for (const f of list[0].files) expect(f).toContain('people.ttl, and the target already has another file there')
  })
  it('lists files without their rules when the copy is interrupted', async () => {
    await publicFolder()
    await pod.fetch(`${POD}open/my%20notes/x.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'x' })
    share({ 'a.txt': 'a', 'b.txt': 'b', '.acl': acl('{root}', `acl:agent <${ME}>`) })
    const stop = new AbortController()
    const inner = session
    session = async (i, n) => { const r = await inner(i, n); if (n?.method === 'PUT' && String(i).endsWith('/a.txt')) stop.abort(); return r }
    const e = await run(`${POD}open/`, ME, { signal: stop.signal }).then(() => null, (x) => x)
    expect(e).toBeInstanceOf(Interrupted)
    expect(e.message).toBe('Cancelled.')
    expect(e.unprotected).toContain('a.txt')
    expect(leftFiles(e)[0].label).toBe('Readable by everyone, without the access rules they should have:')
  })
  describe('with a key', () => {
    it('checks the archive first, and every file against its list', async () => {
      share({ 'a.txt': 'a' })
      archive.s.key = 'ee'.repeat(32)
      await expect(run(POD, ME, { prover: prover() })).rejects.toThrow('could not prove')
      expect(asked).toEqual([])
      expect(archive.s.calls).toEqual(['POST /hello'])
      archive.s.key = KEY
      expect(await run(POD, ME, { prover: prover() })).toMatchObject({ copied: 1, failed: 0 })
      share({ 'c.txt': 'changed' })
      archive.s.listed = [{ path: 'c.txt', size: 7, sha256: '0'.repeat(64) }]
      expect((await run(POD, ME, { prover: prover() })).failed).toBeGreaterThan(0)
      expect(await status('my%20notes/c.txt')).toBe(404)
    })
    it('copies nothing when the archive reports damaged files', async () => {
      Object.assign(archive.s, { key: KEY, damaged: ['b%20c.txt'] })
      share({ 'a.txt': 'a' })
      const e = await run(POD, ME, { prover: prover() }).then(() => null, (x) => x)
      expect(e).toBeInstanceOf(DamagedShare)
      expect(e.paths).toEqual(['b%20c.txt'])
      expect(writes()).toEqual([])
    })
    it('copies the rest and names what is missing', async () => {
      Object.assign(archive.s, { key: KEY, missing: ['b%20c.txt'] })
      share({ 'a.txt': 'a' })
      const r = await run(POD, ME, { prover: prover() })
      expect(r).toMatchObject({ copied: 1, failed: 0, missing: ['b%20c.txt'] })
      expect(leftFiles(r)).toEqual([{ label: 'Left out by Pod Archive (damaged, or their access rules cannot be read):', files: ['b c.txt'] }])
    })
    it('warns when the archive does not know the rules and others can read the target', async () => {
      await publicFolder()
      Object.assign(archive.s, { key: KEY, rules: 'unknown' })
      share({ 'a.txt': 'a' })
      const open = await run(`${POD}open/`, ME, { prover: prover() })
      expect(open.rules).toBe('unknown')
      expect(unknownRules(open, 'open').warning).toContain('does not know the original access rules. What was copied into open can now be read by everyone.')
      expect(unknownRules({ ...open, copied: 0 }, 'open').warning).toBeUndefined()
      expect(unknownRules(await run(POD, ME, { prover: prover() }), 'pod').warning).toBeUndefined()
      for (const rules of ['own', 'inherited']) {
        archive.s.rules = rules
        share({ [`${rules}.txt`]: 'a' })
        const r = await run(`${POD}open/`, ME, { prover: prover() })
        expect(r).toMatchObject({ copied: 1, rules })
        expect(unknownRules(r, 'open').warning).toBeUndefined()
      }
    })
    it('names the parts whose rules the archive could not read', async () => {
      await publicFolder()
      await pod.fetch(`${POD}open/my%20notes/old.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'mine' })
      const odd = 'deep/b%20%E2%80%AEc.txt'
      Object.assign(archive.s, { key: KEY, rulesUnknown: [odd, 'deep/', 'old.txt', 'elsewhere.txt'] })
      share({ 'a.txt': 'a', 'old.txt': 'o', [odd]: 'b' })
      const r = await run(`${POD}open/`, ME, { prover: prover() })
      expect(r).toMatchObject({ rules: 'inherited', copied: 2, rulesUnknown: [odd, 'deep/'] })
      const { warning, list } = unknownRules(r, 'open')
      expect(warning).toContain('of the items listed below. open can be read by everyone')
      expect(list).toEqual([{ label: 'Original access rules not known:', files: ['deep/b \uFFFDc.txt', 'deep/'] }])
      const many = unknownRules({ ...r, rulesUnknown: Array.from({ length: 150 }, (_, i) => `${i}`) }, 'open').list[0].files
      expect(many).toHaveLength(101)
      expect(many[100]).toBe('and 50 more')
      // Only the owner can read the target: nothing to warn about.
      const mine = await run(POD, ME, { prover: prover() })
      expect(mine.rulesUnknown).toHaveLength(3)
      expect(unknownRules(mine, 'pod')).toEqual({ list: [] })
    })
    it('names a single file whose rules the archive could not read, and no other', async () => {
      await publicFolder()
      Object.assign(archive.s, { key: KEY, rulesUnknown: ['deep/a.txt', 'deep/b.txt'] })
      share({ 'deep/a.txt': 'a', 'deep/b.txt': 'b' })
      const r = await bringBack(`${archive.root}deep/a.txt`, `${POD}open/`, session, ME, { signal: live(), archive: archive.origin, prover: prover(), ask: async () => {} })
      expect(r).toMatchObject({ copied: 1, rulesUnknown: ['a.txt'] })
    })
    it('can be cancelled while the archive is still checking', async () => {
      Object.assign(archive.s, { key: KEY, slow: 5000 })
      share({ 'a.txt': 'a' })
      const stop = new AbortController()
      const onCheck = vi.fn(() => { setTimeout(() => stop.abort(), 50) })
      await expect(run(POD, ME, { prover: prover(), signal: stop.signal, onCheck })).rejects.toMatchObject({ name: 'AbortError' })
      expect(onCheck).toHaveBeenCalled()
      expect(writes()).toEqual([])
    })
  })
  it('can be cancelled', async () => {
    share({ 'a.txt': 'a' })
    const stop = new AbortController()
    stop.abort()
    await expect(run(POD, ME, { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(writes()).toEqual([])
  })
})

describe('drags', () => {
  const { window } = new JSDOM()
  const { document, Event } = window
  let host: { [K in keyof DragHost]: ReturnType<typeof vi.fn> }
  let on: ReturnType<typeof createDragHandlers>
  let page: HTMLElement
  beforeEach(() => {
    document.body.innerHTML = `<div class="dk-outline"><li id="folder" about="<${POD}n/>"><span id="name">n</span></li><li id="file" about="<${POD}a.ttl>"></li><a id="web" href="https://www.example.org/">w</a><input id="field"><input id="pick" type="file"></div><p id="out">o</p><input id="bar">`
    page = document.querySelector('.dk-outline')!
    host = { isSolid: vi.fn((u: string) => u.startsWith(POD)), openFolder: vi.fn((p: EventTarget[]) => (p.includes(page) ? POD : null)), mayOffer: vi.fn(() => true), filesDropped: vi.fn(), filesOnSpot: vi.fn(), send: vi.fn(), bringBack: vi.fn(), refuse: vi.fn(), highlight: vi.fn() }
    on = createDragHandlers(host as unknown as DragHost)
  })
  const event = (id: string, data: Record<string, string> = {}, more = {}) => {
    const path: EventTarget[] = []
    for (let n: Node | null = document.getElementById(id); n; n = n.parentNode) path.push(n)
    return {
      isTrusted: true, defaultPrevented: false, composedPath: () => path, stopImmediatePropagation: vi.fn(),
      preventDefault: vi.fn(function (this: any) { this.defaultPrevented = true }),
      dataTransfer: { types: Object.keys(data), dropEffect: 'copy', getData: (t: string) => data[t] ?? '', setData: (t: string, v: string) => { data[t] = v } },
      ...more,
    } as unknown as DragEvent
  }
  const good = `http://127.0.0.1:47800/out/${SHARE}/`

  it('offers Solid rows without the fragment and keeps the dragged data', () => {
    const e = event('folder', { 'text/uri-list': `${POD}card#me` })
    on.dragstart(e)
    expect(host.send).toHaveBeenCalledWith(`${POD}card`, expect.any(Promise))
    expect(e.dataTransfer!.getData('text/uri-list')).toBe(`${POD}card#me`)
    const bare = event('file')
    on.dragstart(bare)
    expect(bare.dataTransfer!.getData('text/uri-list')).toBe(`${POD}a.ttl`)
  })
  it('does not offer web links, or anything a script started', () => {
    on.dragstart(event('web'))
    on.dragstart(event('folder', { 'text/uri-list': `${POD}n/` }, { isTrusted: false }))
    expect(host.send).not.toHaveBeenCalled()
    // A real Event from a script, end to end.
    window.addEventListener('dragstart', on.dragstart as EventListener, { once: true })
    document.getElementById('folder')!.dispatchEvent(new Event('dragstart', { bubbles: true }))
    expect(host.send).not.toHaveBeenCalled()
  })
  it('offers nothing from pods without a login', () => {
    host.mayOffer.mockReturnValue(false)
    on.dragstart(event('folder', { 'text/uri-list': `${POD}n/` }))
    expect(host.send).not.toHaveBeenCalled()
  })
  const finder = (id: string, names = ['x.txt'], more = {}, folder = false) => {
    const e = event(id, { Files: '' }, more)
    Object.assign(e.dataTransfer!, { files: names.map((n) => new File([n], n)), items: [{ webkitGetAsEntry: () => ({ isDirectory: folder }) }] })
    return e
  }
  it('takes files from Finder on a folder only, and keeps them from everything else', () => {
    for (const [id, folder] of [['name', `${POD}n/`], ['file', POD], ['field', POD]]) {
      const over = finder(id)
      on.overFirst(over)
      expect(over.dataTransfer!.dropEffect).toBe('copy')
      const e = finder(id)
      on.dropFirst(e)
      expect(e.preventDefault).toHaveBeenCalled()
      expect(e.stopImmediatePropagation).toHaveBeenCalled()
      expect(host.filesDropped).toHaveBeenLastCalledWith([expect.any(File)], folder)
    }
    for (const id of ['out', 'bar']) {
      const over = finder(id)
      on.overFirst(over)
      expect(over.preventDefault).toHaveBeenCalled()
      expect(over.dataTransfer!.dropEffect).toBe('none')
      const e = finder(id)
      on.dropFirst(e)
      expect(e.preventDefault).toHaveBeenCalled() // or the window would open the file
      expect(e.stopImmediatePropagation).toHaveBeenCalled()
    }
    on.dropFirst(finder('name', ['x'], {}, true))
    expect(host.filesDropped).toHaveBeenCalledTimes(3)
    expect(host.refuse).toHaveBeenCalledTimes(3)
    const pick = finder('pick')
    on.overFirst(pick)
    on.dropFirst(pick)
    expect(pick.preventDefault).not.toHaveBeenCalled()
  })
  it('knows the folder from the view that is shown, not from the address of the tab', () => {
    const at = (el: Element) => { const p: EventTarget[] = []; for (let n: Node | null = el; n; n = n.parentNode) p.push(n); return p }
    expect(shownFolder(at(page))).toBeNull()
    page.innerHTML = '<folder-pane-view><folder-pane-sidebar><i></i></folder-pane-sidebar><folder-pane-container><b></b></folder-pane-container></folder-pane-view>'
    Object.assign(page.querySelector('folder-pane-container')!, { subject: { uri: `${POD}a/` } })
    Object.assign(page.querySelector('folder-pane-view')!, { getActiveContainer: () => ({ uri: `${POD}a/` }) })
    expect(shownFolder(at(page.querySelector('b')!))).toBe(`${POD}a/`)
    expect(shownFolder(at(page))).toBe(`${POD}a/`)
    expect(shownFolder(at(page.querySelector('i')!))).toBeNull()
    expect(shownFolder(at(document.getElementById('out')!))).toBeNull()
  })
  describe('upload from Finder', () => {
    beforeEach(async () => {
      for (const f of ['A', 'B']) await pod.fetch(`${POD}${f}/old.txt`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'old' })
      asked = []
    })
    /** Drop on A; the question stays open until `answer` is called. */
    const dropOnA = async (names: string[]) => {
      host.openFolder.mockReturnValue(`${POD}A/`)
      const stop = new AbortController()
      let open!: OpenQuestion
      let result!: ReturnType<typeof uploadDropped>
      host.filesDropped.mockImplementation((list: File[], folder: string) => {
        result = uploadDropped(list, folder, session, ME, { signal: stop.signal, ask: (q) => askPerson(q, (o) => { open = o }, stop.signal) })
        result.catch(() => {})
      })
      on.dropFirst(finder('file', names))
      await vi.waitFor(() => expect(open).toBeDefined())
      return { open, result, stop }
    }
    it('writes to the folder in the question, even when another one is open by then', async () => {
      const { open, result } = await dropOnA(['x y.txt', 'old.txt', 'x.acl'])
      expect(open.address).toBe(`${POD}A/`)
      expect(open.title).toBe('Upload 3 files into A?')
      // Go to B: another address, another view, and the element that took the drop is gone.
      host.openFolder.mockReturnValue(`${POD}B/`)
      page.innerHTML = `<li id="folder" about="<${POD}B/>"></li>`
      expect(writes()).toEqual([])
      open.answer(true, { isTrusted: false })
      await new Promise((r) => setTimeout(r, 20))
      expect(writes()).toEqual([])
      open.answer(true, { isTrusted: true })
      expect(await result).toEqual({ copied: ['x y.txt'], present: ['old.txt'], failed: [{ name: 'x.acl', error: expect.any(String) }] })
      expect(await text('A/x%20y.txt')).toBe('x y.txt')
      expect(await text('A/old.txt')).toBe('old')
      expect(writes().map((w) => w.url)).toEqual([`${POD}A/x%20y.txt`])
      expect(asked.some((a) => a.url.startsWith(`${POD}B`))).toBe(false)
      expect(await status('B/x%20y.txt')).toBe(404)
    })
    it('says who else can read the folder', async () => {
      expect((await dropOnA(['x.txt'])).open.detail).toBeUndefined()
      await pod.fetch(`${POD}A/.acl`, turtle(`${acl(`${POD}A/`, `acl:agent <${ME}>`)} <#p> a acl:Authorization; ${PUBLIC}; acl:accessTo <${POD}A/>; acl:default <${POD}A/>; acl:mode acl:Read .`))
      expect((await dropOnA(['x.txt'])).open.detail).toBe('Files in A can be read by everyone.')
    })
    it('writes nothing after a no, or when the folder is gone', async () => {
      const no = await dropOnA(['x.txt'])
      no.open.answer(false, { isTrusted: true })
      await expect(no.result).rejects.toBeInstanceOf(Declined)
      expect(writes()).toEqual([])
      const gone = await dropOnA(['x.txt'])
      await pod.fetch(`${POD}A/old.txt`, { method: 'DELETE' })
      await pod.fetch(`${POD}A/`, { method: 'DELETE' })
      gone.open.answer(true, { isTrusted: true })
      await expect(gone.result).rejects.toThrow('not there any more')
      expect(writes()).toEqual([])
    })
  })
  describe("SolidOS's own places for files", () => {
    it('takes them there, and not beside it', () => {
      page.innerHTML = '<div class="contactPane"><img id="photo" class="mugshotImage"><button id="trash"></button></div><div class="meetingPane"><ul><li id="tab"></li></ul><td class="x"></td><ul><li id="other"></li></ul></div>'
      host.openFolder.mockReturnValue(null)
      for (const id of ['photo', 'tab', 'trash', 'other']) {
        const over = finder(id)
        on.overFirst(over)
        const yes = id === 'photo' || id === 'tab'
        expect(over.dataTransfer!.dropEffect).toBe(yes ? 'copy' : 'none')
        host.filesOnSpot.mockClear()
        const e = finder(id)
        on.dropFirst(e)
        expect(e.preventDefault).toHaveBeenCalled()
        expect(host.filesOnSpot).toHaveBeenCalledTimes(yes ? 1 : 0)
      }
      expect(host.filesDropped).not.toHaveBeenCalled()
    })
    /** Like SolidOS: read the file, then PUT it without looking whether the name is taken. */
    const solidOS = () => {
      const errors: unknown[] = []
      const writer = { webOperation: async (method: string, target: any, o: any) => {
        const r = await session(target.uri ?? target, { method, headers: { 'content-type': o.contentType, ...o.headers }, body: o.data })
        if (!r.ok) throw Object.assign(new Error(`Web error: ${r.status}`), { response: r })
        return r
      } }
      const drop = (list: File[], folder: string) => () => {
        for (const f of list) void f.arrayBuffer().then((data) => writer.webOperation('PUT', { uri: folder + encodeURIComponent(f.name) }, { data, contentType: 'image/png' })).catch((e) => errors.push(e))
        return true
      }
      return { writer, drop, errors }
    }
    const login = () => ({ owner: ME, fetch: session })
    it('asks with the address SolidOS writes to, and writes after a yes only', async () => {
      const { writer, drop } = solidOS()
      const list = [new File(['photo'], 'me.png')]
      const ask = vi.fn(async (_: any) => { expect(writes()).toEqual([]) })
      const r = await handToSolidOS(list, drop(list, `${POD}people/1/`), { writer, login, ask, signal: live() })
      expect(ask.mock.calls[0][0]).toMatchObject({ title: 'Upload me.png into 1?', address: `${POD}people/1/me.png` })
      expect(r).toMatchObject({ copied: ['me.png'], failed: [], present: [] })
      expect(await text('people/1/me.png')).toBe('photo')
      asked = []
      const second = [new File(['other'], 'no.png')]
      await expect(handToSolidOS(second, drop(second, `${POD}people/1/`), { writer, login, ask: async () => { throw new Declined('Cancelled.') }, signal: live() })).rejects.toBeInstanceOf(Declined)
      expect(writes()).toEqual([])
      // Other writes of SolidOS are not held.
      await writer.webOperation('PUT', `${POD}people/1/index.ttl`, { data: '<#a> <#b> <#c> .', contentType: 'text/turtle' })
      expect(await status('people/1/index.ttl')).toBe(200)
    })
    it('never replaces a file, above all not the profile card', async () => {
      const { writer, drop } = solidOS()
      const before = await text('profile/card')
      asked = []
      const ask = vi.fn(async () => {})
      const list = [new File(['not a card'], 'card'), new File(['rules!'], 'card.acl')]
      const r = await handToSolidOS(list, drop(list, `${POD}profile/`), { writer, login, ask, signal: live() })
      expect(r).toMatchObject({ copied: [], present: ['card'], failed: [{ name: 'card.acl' }] })
      expect(ask).not.toHaveBeenCalled()
      expect(writes()).toEqual([])
      expect(await text('profile/card')).toBe(before)
    })
    it('says so when SolidOS does not take the file, and lets go again', async () => {
      const { writer } = solidOS()
      const list = [new File(['x'], 'x.png')]
      const o = { writer, login, ask: async () => {}, signal: live(), patience: 30 }
      await expect(handToSolidOS(list, () => false, o)).rejects.toThrow('does not take files')
      await expect(handToSolidOS(list, () => true, o)).rejects.toThrow('did not take')
      await writer.webOperation('PUT', `${POD}x.png`, { data: new ArrayBuffer(1), contentType: 'image/png' })
      expect(await status('x.png')).toBe(200)
    })
  })
  it('treats a cancelled drag, a scripted end and a drop in this window as no drop', async () => {
    const el = document.getElementById('folder')!
    const start = () => { on.dragstart(event('folder', { 'text/uri-list': `${POD}n/` })); return host.send.mock.lastCall![1] as Promise<void> }
    const p1 = start()
    el.dispatchEvent(new Event('dragend'))
    await expect(p1).rejects.toThrow()
    const listeners: ((e: any) => void)[] = []
    vi.spyOn(el, 'addEventListener').mockImplementation(((_: string, f: any) => listeners.push(f)) as any)
    const p2 = start()
    listeners.pop()!({ isTrusted: true, dataTransfer: { dropEffect: 'none' } })
    await expect(p2).rejects.toThrow()
    const p3 = start()
    on.dropFirst(event('out', { 'text/uri-list': `${POD}n/` }))
    listeners.pop()!({ isTrusted: true, dataTransfer: { dropEffect: 'copy' } })
    await expect(p3).rejects.toThrow()
    const p4 = start()
    listeners.pop()!({ isTrusted: true, dataTransfer: { dropEffect: 'copy' } })
    await expect(p4).resolves.toBeUndefined()
  })
  it('takes a share dropped on a folder row, a file row or the page', () => {
    for (const [id, folder] of [['name', `${POD}n/`], ['file', POD], ['web', POD]]) {
      const e = event(id, { 'text/uri-list': good })
      on.dropFirst(e)
      expect(host.bringBack).toHaveBeenLastCalledWith(good, folder)
      expect(e.stopImmediatePropagation).toHaveBeenCalled()
    }
    on.dropFirst(event('out', { 'text/uri-list': good }))
    expect(host.bringBack).toHaveBeenCalledTimes(3)
    expect(host.refuse).toHaveBeenCalledTimes(1)
  })
  it('leaves every other drop to mashlib', () => {
    for (const uri of [`${POD}a.ttl`, `http://127.0.0.1:47801/out/${SHARE}/`, '']) {
      const e = event('folder', uri ? { 'text/uri-list': uri } : { 'text/html': '' })
      on.dropFirst(e)
      expect(e.preventDefault).not.toHaveBeenCalled()
      expect(e.stopImmediatePropagation).not.toHaveBeenCalled()
    }
    on.dropFirst(event('folder', { 'text/uri-list': good }, { isTrusted: false }))
    on.dropFirst(event('field', { 'text/uri-list': good }))
    expect(host.bringBack).not.toHaveBeenCalled()
  })
  it('refuses a malformed share address', () => {
    on.dropFirst(event('folder', { 'text/uri-list': `${good}../../x/` }))
    expect(host.bringBack).not.toHaveBeenCalled()
    expect(host.refuse).toHaveBeenCalled()
  })
  it('never lets the window open what is dropped, but leaves text fields and handled drags alone', () => {
    const over = event('out', { 'text/uri-list': 'https://www.example.org/' })
    on.dragover(over)
    expect(over.preventDefault).toHaveBeenCalled()
    expect(over.dataTransfer!.dropEffect).toBe('none')
    const field = event('field', { 'text/uri-list': 'x' })
    on.dragover(field)
    expect(field.preventDefault).not.toHaveBeenCalled()
    const row = event('name', { 'text/uri-list': 'x' })
    on.dragover(row)
    expect(row.dataTransfer!.dropEffect).toBe('copy')
    expect(host.highlight).toHaveBeenLastCalledWith(document.getElementById('folder'))
  })
})
