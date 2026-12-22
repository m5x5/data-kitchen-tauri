import { describe, expect, it } from 'vitest'
import {
  addBookmark, addRecent, defaultConfig, isBookmarked, MAX_RECENT, moveBookmark, normalizeConfig,
  normalizeState, removeBookmark, updateBookmark, DEFAULT_PANE_URLS, NO_OWNER,
} from '../src/core/config'

describe('config', () => {
  it('ships neutral defaults: no personal addresses, runtime panes off and empty', () => {
    const c = defaultConfig()
    const all = JSON.stringify(c)
    expect(all).not.toMatch(/ts\.net|macbook|michael/i)
    expect(c.home).toBe('kitchen:start')
    expect(c.remoteBase).toBe('')
    expect(c.lastIssuer).toBe('')
    expect(c.pod.ownerWebId).toBe(NO_OWNER)
    expect(c.pod.ssrfAllowIpv4).toBe('')
    expect(c.panes.enabled).toBe(false)
    expect(c.panes.urls).toEqual(DEFAULT_PANE_URLS)
    expect(c.panes.urls).toEqual([])
  })
  it('keeps an existing config as it is', () => {
    const mine = { home: 'https://pod.example/me/', remoteBase: 'https://pod.example/me/', lastIssuer: 'https://idp.example/', bookmarks: [{ id: 'b1', label: 'Mine', uri: 'https://pod.example/me/' }], panes: { enabled: true, urls: ['https://pod.example/p.js'] }, pod: { ownerWebId: 'https://pod.example/me/card#me', trustedIssuers: ['https://idp.example/'], ssrfAllowIpv4: '100.1.2.3' } }
    const c = normalizeConfig(mine)
    expect(c.home).toBe(mine.home)
    expect(c.remoteBase).toBe(mine.remoteBase)
    expect(c.lastIssuer).toBe(mine.lastIssuer)
    expect(c.bookmarks.map((b) => b.uri)).toEqual(['https://pod.example/me/'])
    expect(c.panes).toEqual(mine.panes)
    expect(c.pod.ownerWebId).toBe(mine.pod.ownerWebId)
    expect(c.pod.trustedIssuers).toEqual(mine.pod.trustedIssuers)
    expect(c.pod.ssrfAllowIpv4).toBe('100.1.2.3')
  })
  it('normalizes garbage to defaults', () => {
    expect(normalizeConfig(null)).toEqual(defaultConfig())
    expect(normalizeConfig('x')).toEqual(defaultConfig())
    const c = normalizeConfig({ home: 5, bookmarks: 'no', pod: { preferredPort: 80 }, appearance: 'purple', panes: { enabled: 'yes', urls: [' a.js ', 7, ''] } })
    expect(c.home).toBe(defaultConfig().home)
    expect(c.bookmarks).toEqual(defaultConfig().bookmarks)
    expect(c.pod.preferredPort).toBe(47392)
    expect(c.appearance).toBe('system')
    expect(c.panes).toEqual({ enabled: false, urls: ['a.js'] })
  })
  it('keeps valid values and survives a JSON round trip', () => {
    const c = defaultConfig()
    c.home = 'https://x.example/'
    c.pod.preferredPort = 50000
    c.appearance = 'dark'
    c.bookmarks = addBookmark(c.bookmarks, 'https://y.example/', 'Y')
    const back = normalizeConfig(JSON.parse(JSON.stringify(c)))
    expect(back).toEqual(c)
  })
  it('repairs bookmarks: drops empty URIs, fills labels, dedupes ids', () => {
    const c = normalizeConfig({ bookmarks: [{ id: 'a', uri: 'https://a/' }, { id: 'a', uri: 'https://b/', label: 'B' }, { uri: '' }, null] })
    expect(c.bookmarks.length).toBe(2)
    expect(c.bookmarks[0].label).toBe('https://a/')
    expect(c.bookmarks[1].id).not.toBe('a')
  })
})

describe('bookmarks', () => {
  it('add / update / move / remove', () => {
    let l = addBookmark([], 'https://a/', 'A')
    l = addBookmark(l, 'https://b/')
    l = addBookmark(l, 'https://a/', 'dup')
    expect(l.map((b) => b.label)).toEqual(['A', 'https://b/'])
    expect(isBookmarked(l, 'https://b/')).toBe(true)
    // A shortcut and its full address are the same bookmark.
    const full = (u: string) => u.replace(/^\.\//, 'http://127.0.0.1:1/me/')
    l = addBookmark(l, './public/', 'Public', full)
    expect([isBookmarked(l, 'http://127.0.0.1:1/me/public/', full), isBookmarked(l, './public/', full), isBookmarked(l, './publi', full)]).toEqual([true, true, false])
    expect(addBookmark(l, 'http://127.0.0.1:1/me/public/', 'again', full)).toBe(l)
    l = removeBookmark(l, l[2].id)
    const idB = l[1].id
    l = updateBookmark(l, idB, { label: '  Bee ' })
    expect(l[1].label).toBe('Bee')
    l = updateBookmark(l, idB, { label: '' })
    expect(l[1].label).toBe('https://b/')
    l = moveBookmark(l, idB, -1)
    expect(l[0].id).toBe(idB)
    expect(moveBookmark(l, idB, -1)).toBe(l)
    l = removeBookmark(l, idB)
    expect(l.map((b) => b.uri)).toEqual(['https://a/'])
  })
})

describe('state', () => {
  it('normalizes tabs and active index', () => {
    const s = normalizeState({ tabs: [{ id: 't', history: { entries: ['a', 'b'], index: 1 } }, { history: { entries: [] } }, 'x'], activeTab: 9, recent: [{ uri: 'u', title: 5 }] })
    expect(s.tabs.length).toBe(1)
    expect(s.activeTab).toBe(0)
    expect(s.recent[0]).toEqual({ uri: 'u', title: 'u', visited: 0 })
  })
  it('recent pages: newest first, deduped, capped, no internal pages', () => {
    let r = addRecent([], 'a', 'A', 1)
    r = addRecent(r, 'b', 'B', 2)
    r = addRecent(r, 'a', 'A2', 3)
    r = addRecent(r, 'kitchen:settings', 'S', 4)
    expect(r.map((p) => p.uri)).toEqual(['a', 'b'])
    expect(r[0].title).toBe('A2')
    for (let i = 0; i < 80; i++) r = addRecent(r, 'u' + i, '', i)
    expect(r.length).toBe(MAX_RECENT)
  })
})

describe('tab titles in the saved state', () => {
  it('keeps a saved title and drops a bad one', () => {
    const s = normalizeState({ tabs: [
      { id: 'a', history: { entries: ['https://x/data%20kitchen.ujg.jsonld'], index: 0 }, title: ' data kitchen.ujg.jsonld ' },
      { id: 'b', history: { entries: ['https://x/'], index: 0 }, title: 7 },
    ] })
    expect(s.tabs[0].title).toBe('data kitchen.ujg.jsonld')
    expect(s.tabs[0].history.entries[0]).toBe('https://x/data%20kitchen.ujg.jsonld')
    expect('title' in s.tabs[1]).toBe(false)
  })
})
