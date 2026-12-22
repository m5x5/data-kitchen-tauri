import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as $rdf from 'rdflib'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) })
vi.mock('../src/solid', () => ({ routedFetch: () => (globalThis as any).podFetch, mash: {} }))

import { CATALOG, MAIN_MENU, MORE_MENU, shipped } from '../src/features/plugins/files'
import { parseTurtle, portable, strictIri, useRdf } from '../src/features/plugins/rdf'
import { podFolder, podStorage } from '../src/features/plugins/storage'
import { applyDrop, dropAt } from '../src/features/plugins/drag'
import { fromManifest, looksLikeManifest, pluginAddress } from '../src/features/plugins/add'
import { FORMS, openForm, saveForm } from '../src/features/plugins/settings'
import { appFiles, articleFile, createApp, dokieliArticle } from '../src/features/plugins/solidos'
import { validator } from '../src/features/plugins/shacl'
import { normalizeDoc } from '../src/features/media/model'
import { SOLIDOS_APPS } from '../src/features/plugins/resolve'
import type { Item } from '../src/features/plugins/model'

useRdf($rdf)
const labels = (items: Item[]) => items.map((i) => i.label)

/** A small pod: ETags, If-Match, If-None-Match; optionally closed. */
function pod(status = 0) {
  const files = new Map<string, { text: string; tag: string }>()
  let n = 0
  const log: string[] = []
  const fetch = async (url: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers)
    const f = files.get(url)
    log.push(`${init.method ?? 'GET'} ${url}`)
    if (status) return new Response('', { status })
    if (init.method === 'PUT') {
      if (h.get('if-none-match') === '*' && f) return new Response('', { status: 412 })
      if (h.has('if-match') && h.get('if-match') !== f?.tag) return new Response('', { status: 412 })
      files.set(url, { text: String(init.body), tag: `"${++n}"` })
      return new Response(null, { status: 201 })
    }
    return f ? new Response(init.method === 'HEAD' ? null : f.text, { headers: { etag: f.tag } }) : new Response('', { status: 404 })
  }
  return { files, fetch, log }
}

async function fresh() {
  vi.resetModules()
  const rdf = await import('../src/features/plugins/rdf')
  rdf.useRdf($rdf)
  const { plugins, TABS, BAR } = await import('../src/features/plugins/state')
  const { store } = await import('../src/store')
  return { plugins, TABS, BAR, store }
}
const saved = (uri: string) => mem.get('dk-ui:ui-data/' + uri.split('/').pop())

describe('menus on this Mac', () => {
  beforeEach(() => mem.clear())

  it('starts with the shipped files unchanged and keeps edits over a restart', async () => {
    const x = await fresh()
    await x.plugins.init()
    for (const u of [MAIN_MENU, MORE_MENU, CATALOG]) expect(saved(u)).toBe(shipped(u))
    const penny = x.plugins.model!.catalog(CATALOG + '#Available').find((e) => e.label === 'Penny')!
    const r = x.plugins.edit('Add', (m) => m.add(x.BAR, penny.iri, 0))
    expect(r.ok && (await r.saved)).toBe(true)
    expect(saved(CATALOG)).toBe(shipped(CATALOG)) // untouched files are not rewritten
    const y = await fresh()
    await y.plugins.init()
    expect(labels(y.plugins.model!.items(y.BAR))[0]).toBe('Penny')
  })

  it('undo, redo and restore defaults', async () => {
    const { plugins, TABS } = await fresh()
    await plugins.init()
    const before = labels(plugins.model!.items(TABS))
    plugins.edit('Remove', (m) => m.removeItem(TABS, m.items(TABS)[0].key))
    plugins.edit('Menu', (m) => m.addMenu(TABS, 'Mine'))
    expect(plugins.undoLabel).toBe('Menu')
    plugins.undo()
    plugins.undo()
    expect(labels(plugins.model!.items(TABS))).toEqual(before)
    plugins.redo()
    expect(labels(plugins.model!.items(TABS))).toEqual(before.slice(1))
    expect(plugins.restoreDefaults(false).ok).toBe(true)
    expect(labels(plugins.model!.items(TABS))).toEqual(before)
    await plugins.settled()
    expect(plugins.undo()).toBe('Restore defaults')
    expect(labels(plugins.model!.items(TABS))).toEqual(before.slice(1))
  })

  it('does not save what breaks the shape, and takes it back', async () => {
    const { plugins, TABS, store } = await fresh()
    await plugins.init()
    const text = saved(MAIN_MENU)
    const menu = plugins.model!.items(TABS)[0]
    const r = plugins.edit('Break', (m) => m.graph.removeMatches($rdf.sym(menu.iri), $rdf.sym('http://www.w3.org/ns/ui#label')))
    expect(r.ok && (await r.saved)).toBe(false)
    expect(saved(MAIN_MENU)).toBe(text)
    expect(plugins.model!.items(TABS)[0].label).toBe(menu.label)
    expect(plugins.undoLabel).toBeNull()
    expect(store.ui.toasts[0].text).toMatch(/Not saved/)
  })

  it('keeps a damaged file, shows the defaults and refuses edits', async () => {
    mem.set('dk-ui:ui-data/data-kitchen-main-menu.ttl', 'this is not turtle')
    const { plugins, TABS } = await fresh()
    await plugins.init()
    expect(plugins.canEdit).toBe(false)
    expect(plugins.error).toMatch(/main-menu/)
    expect(plugins.model!.items(TABS).length).toBe(6)
    expect(plugins.edit('x', () => 1).ok).toBe(false)
    expect(saved(MAIN_MENU)).toBe('this is not turtle')
    await plugins.startOver()
    expect(plugins.canEdit).toBe(true)
  })
})

describe('menus on a pod', () => {
  beforeEach(() => mem.clear())
  const folder = 'https://pod.example/settings/dk/'

  it('writes the defaults to an empty folder, then the changes', async () => {
    const p = pod()
    ;(globalThis as any).podFetch = p.fetch
    const { plugins, TABS } = await fresh()
    await plugins.init()
    await plugins.useFolder(folder)
    expect(p.files.get(folder + 'ui-data/data-kitchen-main-menu.ttl')!.text).toBe(shipped(MAIN_MENU))
    const r = plugins.edit('Menu', (m) => m.addMenu(TABS, 'On the pod'))
    expect(r.ok && (await r.saved)).toBe(true)
    expect(p.files.get(folder + 'ui-data/data-kitchen-main-menu.ttl')!.text).toContain('On the pod')
    // Changed somewhere else in the meantime: reported, not overwritten.
    p.files.set(folder + 'ui-data/data-kitchen-main-menu.ttl', { text: shipped(MAIN_MENU)!, tag: '"other"' })
    const late = plugins.edit('Menu', (m) => m.addMenu(TABS, 'Too late'))
    expect(late.ok && (await late.saved)).toBe(false)
    expect(p.files.get(folder + 'ui-data/data-kitchen-main-menu.ttl')!.text).toBe(shipped(MAIN_MENU))
  })

  it('writes files that a strict pod accepts, with every address kept', async () => {
    const before = parseTurtle(shipped(CATALOG)!, CATALOG).statements
    expect(before.filter((s) => s.object.termType === 'NamedNode' && !strictIri(s.object.value)).map((s) => s.object.value)).toEqual(['https://matrix.to/#/#solid-practitioners:matrix.org'])
    const after = parseTurtle(await portable(CATALOG, shipped(CATALOG)!), CATALOG).statements
    expect(after.filter((s) => s.object.termType === 'NamedNode' && !strictIri(s.object.value))).toEqual([])
    expect(after.map((s) => s.object.value).filter((v) => v.includes('matrix.to'))).toEqual(['https://matrix.to/#/#solid-practitioners:matrix.org'])
    expect(after).toHaveLength(before.length)
    expect(await portable(MORE_MENU, shipped(MORE_MENU)!)).toBe(shipped(MORE_MENU))
  })

  it('refuses a folder it may not use and stays on this Mac', async () => {
    ;(globalThis as any).podFetch = pod(403).fetch
    const { plugins } = await fresh()
    await plugins.init()
    await expect(plugins.useFolder(folder)).rejects.toThrow(/no access/)
    expect(plugins.prefs.folder).toBe('')
    expect(plugins.canEdit).toBe(true)
  })

  it('checks the folder address and sends conditions with every write', async () => {
    expect(podFolder(' https://pod.example/a ')).toBe('https://pod.example/a/')
    for (const bad of ['a', 'http://pod.example/', 'https://pod.example/?x', 'https://u:p@pod.example/']) expect(() => podFolder(bad)).toThrow()
    const p = pod()
    const s = podStorage(folder, p.fetch)
    expect(await s.read('a.ttl')).toBeNull()
    await s.write('a.ttl', '1')
    await s.write('a.ttl', '2')
    expect(p.files.get(folder + 'a.ttl')!.text).toBe('2')
    const late = podStorage(folder, p.fetch)
    await late.read('a.ttl')
    await s.write('a.ttl', '3')
    await expect(late.write('a.ttl', '4')).rejects.toThrow(/somewhere else/)
  })
})

describe('drag and drop', () => {
  it('drops before, after or into a row', () => {
    const row = { menu: 'm', index: 2, submenu: 's', size: 4 }
    expect(dropAt(row, 0.1)).toEqual({ menu: 'm', index: 2, into: false })
    expect(dropAt(row, 0.9)).toEqual({ menu: 'm', index: 3, into: false })
    expect(dropAt(row, 0.5)).toEqual({ menu: 's', index: 4, into: true })
    expect(dropAt({ ...row, submenu: null }, 0.5).into).toBe(false)
  })
  it('moves an entry to where the line was', async () => {
    mem.clear()
    const { plugins, BAR } = await fresh()
    await plugins.init()
    const m = plugins.model!
    const items = m.items(BAR)
    applyDrop(m, { from: 'menu', menu: BAR, key: items[0].key, index: 0, label: '' }, { menu: BAR, index: 3, into: false })
    expect(labels(m.items(BAR)).slice(0, 4)).toEqual([items[1], items[2], items[0], items[3]].map((i) => i.label))
    applyDrop(m, { from: 'menu', menu: BAR, key: items[0].key, index: 2, label: '' }, { menu: BAR, index: 0, into: false })
    expect(labels(m.items(BAR))).toEqual(labels(items))
  })
})

describe('adding a plugin', () => {
  const P = '@prefix ui: <http://www.w3.org/ns/ui#>. @prefix schema: <http://schema.org/>.\n'
  const no = () => false
  it('takes a manifest like the shipped ones', () => {
    const f = fromManifest(shipped('https://data-kitchen.invalid/dk-pod/dk/plugins/penny.ttl')!, 'https://x.example/penny.ttl', no)
    expect(f.entry).toMatchObject({ label: 'Penny', kind: 'link', url: 'https://penny.vincenttunru.com/' })
  })
  it('completes a bare ui:Link and puts it into the catalog with its topics', async () => {
    mem.clear()
    const f = fromManifest(P + '<> a ui:Link; ui:label "Mine"; schema:url <https://mine.example/>; schema:keywords "Tools"; schema:additionalProperty [ schema:name "lang"; schema:value "en" ].', null, no)
    const { plugins } = await fresh()
    await plugins.init()
    const r = plugins.edit('Add', (m) => m.addEntry(f.graph, f.subject, CATALOG + '#Available', null))
    expect(r.ok && (await r.saved)).toBe(true)
    const e = plugins.model!.catalog(CATALOG + '#Available').find((x) => x.label === 'Mine')!
    expect(e).toMatchObject({ kind: 'link', topics: ['Tools'], params: [['lang', 'en']] })
    expect(plugins.edit('Again', (m) => m.addEntry(f.graph, f.subject, CATALOG + '#Available', null))).toMatchObject({ ok: false, error: expect.stringContaining('already in the catalog') })
    plugins.edit('Delete', (m) => m.deleteEntry(e.iri))
    await plugins.settled()
    expect(saved(CATALOG)).not.toContain('mine.example')
  })
  it('refuses code and commands from elsewhere, and says why', () => {
    const c = (type: string, url: string) => () => fromManifest(`${P}<> a ui:Plugin; schema:additionalType ui:${type}; ui:label "X"; schema:url <${url}>.`, 'https://evil.example/x.ttl', no)
    expect(c('Component', 'https://evil.example/my-tag.js')).toThrow(/run code from evil\.example/)
    expect(c('Component', 'my-tag.js')).toThrow(/evil\.example/)
    expect(c('Command', 'https://evil.example/c.ttl#restartApp')).toThrow(/not a command/)
    expect(c('Link', 'javascript:alert(1)')).toThrow(/http/)
    expect(() => pluginAddress('https://evil.example/plugin.js')).toThrow(/program/)
    expect(() => pluginAddress('file:///etc/passwd')).toThrow(/http/)
    expect(() => pluginAddress('https://me:secret@x.example/')).toThrow(/password/)
    expect(pluginAddress('example.org/app')).toBe('https://example.org/app')
  })
  it('explains unusable manifests', () => {
    expect(() => fromManifest('@prefix nope', null, no)).toThrow(/not valid Turtle/)
    expect(() => fromManifest(P + '<> a schema:Thing.', null, no)).toThrow(/No plugin found/)
    expect(() => fromManifest(P + '<#a> a ui:Link. <#b> a ui:Link.', null, no)).toThrow(/2 plugins/)
    expect(looksLikeManifest('https://example.org')).toBe(false)
    expect(looksLikeManifest(P)).toBe(true)
  })
})

describe('plugin settings', () => {
  const media = normalizeDoc({ weather: { place: { name: 'Hamburg', lat: 53.55, lon: 9.99 }, units: 'fahrenheit' }, clocks: ['Europe/London', 'Asia/Tokyo'], engines: [{ id: 'wp', label: 'WP', template: 'https://en.wikipedia.org/w/index.php?search={query}' }], calendars: [{ url: 'https://c.example/a.ics', label: 'A' }] })
  const form = (id: string) => FORMS.find((f) => f.id === id)!
  const first = (o: any, name: string) => o.draft.values[o.fields.find((f: any) => f.name === name).path]

  it('shows what the pages use, and saving unchanged forms changes nothing there', async () => {
    for (const f of FORMS) {
      const o = openForm(f, null, media)
      const r = await saveForm(o, o.draft, media, validator)
      expect(r.problems, f.id).toEqual([])
      if ('patch' in r) expect(normalizeDoc({ ...media, ...r.patch }), f.id).toEqual(media)
    }
    expect(first(openForm(form('weather'), null, media), 'Place')).toEqual([{ text: 'Hamburg' }])
  })
  it('writes the settings file and keeps what the app does not use', async () => {
    const o = openForm(form('weather'), null, media)
    expect(o.notUsed).toEqual(['Forecast window (hours)'])
    first(o, 'Latitude')[0] = { text: '48.1' }
    const r = await saveForm(o, o.draft, media, validator)
    if (!('patch' in r)) throw new Error('not saved')
    expect(r.path).toBe('plugins/weather/weather-settings.ttl')
    expect(r.patch.weather).toEqual({ place: { name: 'Hamburg', lat: 48.1, lon: 9.99 }, units: 'fahrenheit' })
    expect(r.turtle).toMatch(/hours 12/)
    expect(first(openForm(form('weather'), r.turtle, normalizeDoc(null)), 'Latitude')).toEqual([{ text: '48.1' }])
  })
  it('refuses bad values with a message at the field', async () => {
    const bad = async (id: string, name: string, v: any) => {
      const o = openForm(form(id), null, media)
      const f = o.fields.find((x) => x.name === name)!
      o.draft.values[f.path] = v
      const r = await saveForm(o, o.draft, media, validator)
      expect('patch' in r, `${id} ${name}`).toBe(false)
      expect(r.problems[0].path).toBe(f.path)
    }
    await bad('weather', 'Latitude', [{ text: 'north' }])
    await bad('weather', 'Latitude', [{ text: '95' }])
    await bad('weather', 'Place', [])
    await bad('clock', 'Extra timezone (IANA name)', [{ text: 'Mars/Base' }])
    await bad('calendar', 'Source feed URL', [{ text: 'not an address' }])
    await bad('calendar', 'Source feed URL', [{ iri: 'file:///x.ics' }])
    await bad('search', 'Engines', [{ record: { id: '', values: { 'http://purl.org/dc/terms/title': [{ text: 'X' }], 'http://www.w3.org/ns/hydra/core#template': [{ text: 'https://x.example/' }] } } }])
  })
})

describe('SolidOS apps', () => {
  const me = 'https://me.example/card#me'
  it('makes documents from the templates with the user as author', () => {
    for (const app of SOLIDOS_APPS) {
      const files = appFiles(app, me, new Date('2026-12-21T10:00:00Z'))
      expect(files.at(-1)!.name).toBe('index.ttl')
      for (const f of files) {
        expect(f.turtle).not.toContain('/dk-pod/')
        $rdf.parse(f.turtle, $rdf.graph(), 'https://pod.example/x/' + f.name, 'text/turtle')
      }
    }
    const g = $rdf.graph()
    for (const f of appFiles('tasks', me)) $rdf.parse(f.turtle, g, 'https://pod.example/x/' + f.name, 'text/turtle')
    const flow = 'http://www.w3.org/2005/01/wf/flow#' // the namespace SolidOS looks for
    expect(g.holds($rdf.sym('https://pod.example/x/index.ttl#this'), $rdf.sym('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), $rdf.sym(flow + 'Tracker'))).toBe(true)
    expect(g.any($rdf.sym('https://pod.example/x/index.ttl#this'), $rdf.sym(flow + 'stateStore'))?.value).toBe('https://pod.example/x/state.ttl')
    const notes = appFiles('notes', me, new Date('2026-12-21T10:00:00Z'))[0].turtle
    expect(notes).toContain(`<${me}>`)
    expect(notes).toContain('"2026-12-21T10:00:00Z"^^xsd:dateTime')
    expect(() => appFiles('notes', 'x> <y')).toThrow()
  })
  it('creates them without replacing anything', async () => {
    const p = pod()
    p.files.set('https://pod.example/c/people.ttl', { text: 'mine', tag: '"0"' })
    await createApp('contacts', 'https://pod.example/c/index.ttl#this', me, p.fetch)
    expect([...p.files.keys()].map((k) => k.split('/').pop())).toEqual(['people.ttl', 'groups.ttl', 'index.ttl'])
    expect(p.files.get('https://pod.example/c/people.ttl')!.text).toBe('mine')
    await expect(createApp('chat', 'https://pod.example/c/chat.ttl#this', me, pod(403).fetch)).rejects.toThrow(/may not write/)
  })
  it('escapes the title of a dokieli article', () => {
    expect(dokieliArticle('<script>x</script> & "y"')).not.toContain('<script>x')
    expect(articleFile('Über Solid & Co.')).toBe('uber-solid-co.html')
    expect(articleFile('///')).toBe('article.html')
  })
})
