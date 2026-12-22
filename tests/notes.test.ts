import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isWebTab, noteAddress, opens, standIn, takesNotes, webAddress } from '../src/features/notes/place'
import { Notes } from '../src/features/notes/service'
import { registerInternalPage } from '../src/core/uri'

const tools: { options: any; stopped: boolean }[] = []
vi.mock('annotate-widget/embed', async (original) => ({
  ...(await original<object>()),
  embedAnnotations: (options: any) => {
    const tool = { options, stopped: false }
    tools.push(tool)
    return { state: () => ({ available: !tool.stopped, waiting: 0 }), subscribe: () => () => {}, toggle: () => {}, check: async () => true, unsaved: () => true, stop: () => void (tool.stopped = true) }
  },
}))
for (const p of ['web', 'transfer', 'query']) registerInternalPage(p)

describe('the address of a note', () => {
  it('is the page or the resource', () => {
    expect(noteAddress('kitchen:start')).toBe('kitchen:start')
    expect(noteAddress('kitchen:settings#text-size')).toBe('kitchen:settings')
    expect(noteAddress('https://pod.example/profile/card#me')).toBe('https://pod.example/profile/card#me')
  })
  it('never holds secrets or other addresses', () => {
    expect(noteAddress('https://me:SECRET@pod.example/x?code=SECRET&state=SECRET')).toBe('https://pod.example/x')
    expect(noteAddress('https://pod.example/#access_token=SECRET')).toBe('https://pod.example/')
    expect(noteAddress('kitchen:transfer?view=copy&source=https%3A%2F%2Fpod.example%2F%3Ftoken%3DSECRET')).toBe('kitchen:transfer')
    expect(noteAddress('kitchen:query?q=SECRET')).toBe('kitchen:query')
  })
  it('there is none for web pages and unknown addresses', () => {
    for (const uri of ['kitchen:web?url=https%3A%2F%2Fexample.org%2F', 'kitchen:web', 'kitchen:nonsense', 'javascript:alert(1)', 'file:///etc/passwd', '', null, undefined]) expect(noteAddress(uri), String(uri)).toBeNull()
    expect(isWebTab('kitchen:web?url=https%3A%2F%2Fexample.org%2F')).toBe(true)
    expect(isWebTab('https://example.org/')).toBe(false)
  })
  it('only web addresses without a password can be opened', () => {
    expect(webAddress('https://pod.example/a')?.host).toBe('pod.example')
    for (const bad of ['https://me:pw@pod.example/', 'https://me@pod.example/', 'javascript:alert(1)', 'kitchen:start']) expect(webAddress(bad), bad).toBeNull()
  })
  it('an address from the pod opens only if it could be one of ours', () => {
    expect(opens('kitchen:settings')).toBe(true)
    expect(opens('https://pod.example/profile/card#me')).toBe(true)
    for (const bad of ['javascript:alert(1)', 'https://pod.example/?x=1', 'kitchen:web?url=https%3A%2F%2Fevil.example', 'kitchen:transfer?view=copy&source=x', 'https://a:b@pod.example/']) expect(opens(bad), bad).toBe(false)
  })
})

describe('which builds take notes', () => {
  const real = { tauri: true, e2e: false, origin: 'http://localhost:47391' }
  it('only the real app', () => {
    expect(takesNotes(real)).toBe(true)
    expect(takesNotes({ ...real, e2e: true })).toBe(false)
    expect(takesNotes({ ...real, tauri: false })).toBe(false)
    expect(takesNotes({ ...real, origin: 'http://localhost:50123' })).toBe(false)
  })
  it('a test never gets the real bridge', () => {
    expect(standIn('http://127.0.0.1:5001')).toBe('http://127.0.0.1:5001')
    for (const a of ['http://127.0.0.1:4790', 'http://localhost:4790/']) expect(() => standIn(a)).toThrow()
  })
})

describe('the switch', () => {
  const stored = new Map<string, string>()
  const view = {} as Element
  let tab = { id: 't1', uri: 'kitchen:start' as string | null, title: 'New Tab', view }
  const opened: string[] = []
  const make = () => new Notes({ tab: () => tab, onTabs: () => () => {}, open: (a) => void opened.push(a), openLink: () => {} })
  beforeEach(() => {
    tools.length = 0; opened.length = 0; stored.clear()
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) })
  })
  afterEach(() => vi.unstubAllGlobals())
  it('is on by default, takes the tool away at once, and is remembered', async () => {
    const notes = make()
    await notes.start()
    expect([notes.on, notes.available, tools.length]).toEqual([true, true, 1])
    await notes.turn(false)
    expect([notes.on, notes.available, tools[0].stopped]).toEqual([false, false, true])
    const next = make()
    await next.start()
    expect([next.available, tools.length]).toEqual([false, 1])
    await next.turn(true)
    expect([next.available, tools.length]).toEqual([true, 2])
  })
  it('counts unsent notes, also when switched off, and deletes only when asked', async () => {
    vi.stubGlobal('window', { localStorage, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} })
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    stored.set('annotate-widget:outbox:data-kitchen', JSON.stringify([{ id: 'a', at: at(40), kind: 'note' }, { id: 'b', at: at(1), kind: 'note' }]))
    const notes = make()
    await notes.start()
    await notes.turn(false)
    expect(notes.unsent).toEqual({ total: 2, old: 1 })
    expect(notes.unsaved).toBe(false)
    notes.deleteUnsent('old')
    expect(notes.unsent).toEqual({ total: 1, old: 0 })
    notes.deleteUnsent('all')
    expect(notes.unsent).toEqual({ total: 0, old: 0 })
  })
  it('does nothing before it is started', async () => {
    const notes = make()
    await notes.turn(true)
    expect(tools).toHaveLength(0)
  })
  it('follows the tab, leaves the shortcut to the menu, and opens only own addresses', async () => {
    const notes = make()
    await notes.start()
    const { options } = tools[0]
    expect(options).toMatchObject({ project: 'data-kitchen', shortcut: false })
    expect(options.place().address).toBe('kitchen:start')
    const before = options.place().key
    tab = { ...tab, id: 't2' }
    expect(options.place().key).not.toBe(before)
    tab = { ...tab, uri: 'https://pod.example/a?token=SECRET', title: 'a' }
    expect(options.place()).toMatchObject({ address: 'https://pod.example/a', title: 'a' })
    expect(options.within()).toBe(view)
    options.open('javascript:alert(1)')
    options.open('kitchen:settings')
    expect(opened).toEqual(['kitchen:settings'])
  })
})
