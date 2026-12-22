import { describe, expect, it } from 'vitest'
import { entries, hit, place, webAddress, type MenuContext } from '../src/features/context-menu/model'

const el = (tagName: string, a: Record<string, string> = {}, more = {}) => ({ tagName, getAttribute: (n: string) => a[n] ?? null, ...more })
const APP = 'http://localhost:47391'
const target = (...path: unknown[]) => { const h = hit(path, APP); return h.menu === 'app' ? h.target : 'native' }

describe('what was clicked', () => {
  it('finds links from an element inside them', () => {
    expect(target(el('SVG'), el('A', { href: 'https://x/a#b' }), el('DIV'))).toEqual({ uri: 'https://x/a#b', kind: 'link' })
  })
  it('finds databrowser items, without the angle brackets', () => {
    expect(target(el('SPAN'), el('TD', { about: '<https://x/a#me>' }))).toEqual({ uri: 'https://x/a#me', kind: 'item' })
    expect(target(el('TD', { 'data-uri': 'https://x/q' }))).toEqual({ uri: 'https://x/q', kind: 'link' })
  })
  it('ignores blank nodes, the app itself and scripts', () => {
    expect(target(el('TD', { about: '_:b1' }))).toBeNull()
    expect(target(el('A', { href: '#' }), el('TR', { about: '<https://x/row>' }))).toMatchObject({ uri: 'https://x/row' })
    expect(target(el('A', { href: APP + '/index.html' }))).toBeNull()
    for (const u of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'kitchen:settings']) expect(webAddress(u)).toBeNull()
  })
  it('leaves text fields alone', () => {
    expect(target(el('INPUT', { type: 'text' }), el('A', { href: 'https://x/' }))).toBe('native')
    expect(target(el('INPUT'))).toBe('native')
    expect(target(el('TEXTAREA'))).toBe('native')
    expect(target(el('B', {}, { isContentEditable: true }))).toBe('native')
    expect(target(el('INPUT', { type: 'checkbox' }))).toBeNull()
  })
})

const ctx = (c: Partial<MenuContext>): MenuContext => ({ target: null, page: null, canBack: false, canForward: false, canUp: false, editors: [], transfer: true, ...c })
const ids = (c: Partial<MenuContext>) => entries(ctx(c)).flat().map((e) => e.id)
describe('entries', () => {
  it('offers everything from both originals on an item', () => {
    expect(ids({ target: { uri: 'https://x/a.ttl', kind: 'item' }, editors: [{ name: 'Zed' }] })).toEqual(['rebase', 'new-tab', 'web', 'browser', 'copy', 'save-pod', 'save-mac', 'transfer', 'query', 'graph', 'edit:0', 'up', 'back', 'forward', 'reload', 'devtools'])
  })
  it('acts on the page when nothing was hit, and only navigates on pages of the app', () => {
    expect(ids({ page: 'https://x/' })).toEqual(['web', 'browser', 'copy', 'save-pod', 'save-mac', 'transfer', 'sync', 'query', 'graph', 'up', 'back', 'forward', 'reload', 'devtools'])
    expect(ids({})).toEqual(['up', 'back', 'forward', 'reload', 'devtools'])
    expect(ids({ target: { uri: 'mailto:a@b.c', kind: 'link' } }).slice(0, 2)).toEqual(['browser', 'copy'])
  })
  it('does not offer to copy or sync when that is not part of the build', () => {
    for (const c of [{ page: 'https://x/' }, { target: { uri: 'https://x/a.ttl', kind: 'item' as const } }, { target: { uri: 'https://x/dir/', kind: 'item' as const } }]) {
      const without = ids({ ...c, transfer: false })
      expect(without).toEqual(ids(c).filter((id) => id !== 'transfer' && id !== 'sync'))
      expect(without).toContain('save-pod')
    }
  })
  it('does not offer editors for folders, and leads to the settings without any', () => {
    expect(ids({ target: { uri: 'https://x/dir/#a', kind: 'item' }, editors: [{ name: 'Zed' }] })).not.toContain('edit:0')
    expect(ids({ target: { uri: 'https://x/a', kind: 'item' } })).toContain('edit-setup')
  })
  it('disables what is not possible', () => {
    const e = entries(ctx({ canBack: true })).flat()
    expect(e.find((x) => x.id === 'back')!.disabled).toBe(false)
    expect(e.find((x) => x.id === 'up')!.disabled).toBe(true)
  })
})
it('stays inside the window', () => {
  expect(place(100, 100, 200, 300, 1000, 800)).toEqual({ left: 100, top: 100 })
  expect(place(990, 790, 200, 300, 1000, 800)).toEqual({ left: 790, top: 494 })
  expect(place(5, 5, 200, 900, 1000, 800)).toEqual({ left: 6, top: 6 })
})
