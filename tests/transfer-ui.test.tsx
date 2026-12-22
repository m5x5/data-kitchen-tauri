/** The page itself, clicked through in jsdom, on in-memory pods. */
// @ts-expect-error jsdom has no types here
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { A, ANN, B, BOB, PUBLIC, rules, side, text, type Side } from './transfer-pods'

const dom = new JSDOM('<!doctype html><div id="app"></div><div id="dk-overlay"></div>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const k of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage', 'location', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'DOMParser', 'XMLSerializer', 'SVGElement', 'MutationObserver'])
  Object.defineProperty(globalThis, k, { value: (dom.window as never)[k] ?? dom.window, configurable: true, writable: true })
dom.window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never

let a: Side, b: Side
const logins = () => [...(a.loggedIn ? [{ base: A, login: a.login }] : []), ...(b.loggedIn ? [{ base: B, login: b.login }] : [])]
const world = vi.hoisted(() => ({ pairs: null as never as import('../src/features/transfer/pairs').Pairs, offline: false }))

vi.mock('../src/features/transfer/app', () => ({
  get pairs() { return world.pairs },
  ownPods: () => logins().map((l) => ({ url: l.base, label: l.base, kind: 'location' })),
  loginAt: (u: string) => logins().find((l) => u.startsWith(l.base))?.login ?? null,
  sideAt: (u: string) => { const l = logins().find((x) => u.startsWith(x.base)); return l ? { url: u, webId: l.login.webId } : null },
  sideName: (u: string) => new URL(u).host,
  offline: () => world.offline,
}))
vi.mock('../src/features/files/sessions', async (real) => ({
  ...(await real<object>()),
  webIdFor: (_: string, u: string) => logins().find((l) => u.startsWith(l.base))?.login.webId ?? null,
  podSpaceFor: () => ({ list: async () => ({ entries: [] }) }),
}))

const { render } = await import('preact')
const { MemoryDb } = await import('../src/features/transfer/db')
const { Pairs } = await import('../src/features/transfer/pairs')
const { CopyView } = await import('../src/features/transfer/CopyView')
const { SyncView } = await import('../src/features/transfer/SyncView')

const root = document.getElementById('app')!
const until = async <T,>(f: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)) }
  throw new Error(`${what} never came:\n${document.body.textContent}`)
}
const see = (words: string) => until(() => document.body.textContent!.includes(words), words)
const button = (words: string) => until(() => [...document.querySelectorAll('button')].find((x) => x.textContent!.trim() === words && !x.disabled), `button "${words}"`)
const press = async (words: string) => (await button(words)).click()
const type = async (id: string, v: string) => {
  const i = await until(() => document.getElementById(id) as HTMLInputElement | null, id)
  i.value = v
  i.dispatchEvent(new Event('input', { bubbles: true }))
  await until(() => i.isConnected && i.value === v, v)
}

beforeEach(async () => {
  a = await side(A, ANN)
  b = await side(B, BOB)
  world.offline = false
  world.pairs = new Pairs({ db: new MemoryDb(), now: Date.now, lock: async (_, __, w) => { await w(); return true }, loginFor: (s) => (s.webId === ANN ? a : b).loggedIn ? (s.webId === ANN ? a : b).login : { wait: 'Waiting for the login as Bob.' } })
  await a.put('n/one.txt', text('one'))
})
afterEach(() => render(null, root))

describe('copy', () => {
  const check = async () => {
    render(<CopyView initial={`${A}n/`} />, root)
    await type('dk-transfer-into', B)
    await see('The copy will be')
    await press('Check what will be copied')
  }
  it('shows, copies, and removes the originals only after a question', async () => {
    await check()
    await press('Copy 1 file')
    await see('1 file copied')
    expect(await a.status('n/one.txt')).toBe(200)
    await press('Remove the originals…')
    await see('There is no undo.')
    expect(await a.status('n/one.txt')).toBe(200)
    await until(() => document.activeElement?.textContent === 'Cancel', 'focus on Cancel')
    await press('Remove the originals')
    await see('1 original removed')
    expect([await a.status('n/one.txt'), await b.text('n/one.txt')]).toEqual([404, 'one'])
  })
  it('does not offer to remove originals that are kept in sync, and says why', async () => {
    const sides = { a: { url: `${A}n/`, webId: ANN }, b: { url: `${B}other/`, webId: BOB }, minutes: 0 }
    await world.pairs.add(sides, (await world.pairs.preview(sides, { signal: new AbortController().signal })).agreement)
    await until(() => !world.pairs.running.size, 'the end of the sync')
    await check()
    await press('Copy 1 file')
    await see('is kept in sync with')
    expect(document.body.textContent).not.toContain('Remove the originals…')
    await world.pairs.remove(world.pairs.list[0].id)
    await button('Remove the originals…')
  })
  it('starts only with a second yes when more people could read the copies', async () => {
    await b.put('.acl', rules(B, BOB, PUBLIC))
    await check()
    await see('could be read by more people than now: everyone')
    const start = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Copy 1 file')!
    expect(start.disabled).toBe(true)
    document.getElementById('dk-transfer-understood')!.click()
    await press('Copy 1 file')
    await see('1 file copied')
  })
  it('names what failed and does not offer to remove the originals', async () => {
    await a.put('n/two.txt', text('two'))
    await check()
    await button('Copy 2 files')
    b.hook = (m, u) => (m === 'PUT' && u.endsWith('two.txt') ? new Response('full', { status: 507 }) : undefined)
    await press('Copy 2 files')
    await see('1 file copied, 1 not')
    expect(document.body.textContent).toMatch(/two\.txt: .*507/)
    expect(document.body.textContent).not.toContain('Remove the originals…')
  })
  it('logged out and offline', async () => {
    b.loggedIn = a.loggedIn = false
    render(<CopyView initial="" />, root)
    await see('You are not logged in to any pod.')
    render(null, root)
    a.loggedIn = world.offline = true
    await check()
    await see('This Mac is offline.')
    await see('Log in to the pod you copy to first.')
  })
})

describe('sync', () => {
  const add = async () => {
    render(<SyncView initial={`${A}n/`} />, root)
    await type('dk-sync-into', B)
    await until(() => (document.getElementById('dk-sync-second') as HTMLInputElement).value === `${B}n/`, 'suggestion')
    await press('Check what will happen')
  }
  it('is empty, shows the first run, keeps the list, pauses and stops', async () => {
    render(<SyncView initial="" />, root)
    await see('No folder is synced yet.')
    render(null, root)
    await add()
    await see('1 new file')
    expect(b.log).toEqual([])
    await press('Start syncing')
    await see('In sync, checked')
    expect(await b.text('n/one.txt')).toBe('one')
    await press('Pause')
    await see('Paused')
    await press('Resume')
    await press('Stop syncing…')
    await see('Nothing is deleted.')
    await press('Stop syncing')
    await see('No folder is synced yet.')
    expect(await b.text('n/one.txt')).toBe('one')
  })
  it('the first sync can be cancelled, and is looked at again before it goes on', async () => {
    const sides = { a: { url: `${A}n/`, webId: ANN }, b: { url: `${B}n/`, webId: BOB }, minutes: 0 }
    const { agreement } = await world.pairs.preview(sides, { signal: new AbortController().signal })
    let go = () => {}
    const wait = new Promise<void>((r) => { go = r })
    b.hook = async (m, u) => { if (m === 'PUT' && u.endsWith('one.txt')) await wait }
    render(<SyncView initial="" />, root)
    await world.pairs.add(sides, agreement)
    const cancel = await button('Cancel')
    expect(document.body.textContent).not.toContain('did not finish')
    cancel.click()
    go()
    await button('Look at it…')
    await see('The first sync did not finish.')
  })
  it('asks when files disappeared, and shows which would be deleted', async () => {
    await add()
    await press('Start syncing')
    await see('In sync, checked')
    await b.del('n/one.txt')
    await press('Sync now')
    await see('1 file of 1 disappeared')
    await press('Look at it…')
    await see('Will be deleted in a.example: 1')
    expect(await a.status('n/one.txt')).toBe(200)
    await press('Continue syncing')
    await see('In sync, checked')
    expect(await a.status('n/one.txt')).toBe(404)
  })
  it('says why it waits or fails', async () => {
    await add()
    await press('Start syncing')
    await see('In sync, checked')
    b.hook = () => { throw new TypeError('Load failed') }
    await press('Sync now')
    await see('The last sync failed. Next try in 10 minutes.')
    b.loggedIn = false
    render(<SyncView key="again" initial="" />, root)
    await see('Waiting for the login as Bob.')
  })
})
