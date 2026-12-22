import { beforeAll, describe, expect, it } from 'vitest'
import * as $rdf from 'rdflib'
import { CATALOG, COMMANDS, MAIN_MENU, MORE_MENU, shipped, shippedFiles, UI_SHAPES, UI_VOCAB } from '../src/features/plugins/files'
import { UiModel, type Item } from '../src/features/plugins/model'
import { graphOf, NS, parseTurtle, sym, useRdf, value } from '../src/features/plugins/rdf'
import { COMMAND_KEYS, resolve } from '../src/features/plugins/resolve'
import { emptyRecord, fieldsOf, readDraft, shapeFor, writeDraft } from '../src/features/plugins/form'
import { validator } from '../src/features/plugins/shacl'

beforeAll(() => useRdf($rdf))

const TABS = MAIN_MENU + '#Tabs'
const BAR = MAIN_MENU + '#Bar'
const MORE = MORE_MENU + '#More'
const AVAILABLE = CATALOG + '#Available'

function model(extra = ''): UiModel {
  const m = UiModel.from({ [CATALOG]: shipped(CATALOG)!, [MAIN_MENU]: shipped(MAIN_MENU)! + extra, [MORE_MENU]: shipped(MORE_MENU)!, [COMMANDS]: shipped(COMMANDS)! })
  for (const d of m.missingDocs()) m.addDoc(d, shipped(d)!)
  return m
}
const labels = (items: Item[]) => items.map((i) => i.label)

/** Statements of a document with blank nodes described by their content, for comparing files. */
function canon(statements: any[]): string[] {
  const g = graphOf(statements)
  const show = (n: any, depth = 0): string => {
    if (n.termType === 'Collection') return `(${n.elements.map((e: any) => show(e, depth + 1)).join(' ')})`
    if (n.termType === 'BlankNode') return depth > 4 ? '[…]' : `[${g.statementsMatching(n).map((s: any) => s.predicate.value + ' ' + show(s.object, depth + 1)).sort().join(';')}]`
    return n.termType === 'Literal' ? `"${n.value}"^^${n.datatype?.value}@${n.language ?? ''}` : `<${n.value}>`
  }
  return statements.filter((s) => s.subject.termType !== 'BlankNode').map((s) => `${show(s.subject)} ${show(s.predicate)} ${show(s.object)}`).sort()
}

describe('Data Kitchen files', () => {
  it('parses every shipped file and writes it back without losing a triple', async () => {
    const files = shippedFiles()
    expect(files.length).toBeGreaterThan(105)
    for (const uri of files) {
      const doc = parseTurtle(shipped(uri)!, uri)
      if (!doc.statements.length) { expect(uri).toMatch(/contacts\/(groups|people)\.ttl$/); continue }
      const m = UiModel.from({ [uri]: shipped(uri)! })
      const again = parseTurtle(await m.turtle(uri), uri)
      expect(canon(again.statements), uri).toEqual(canon(doc.statements))
    }
  })

  it('reads the menus in the order of their positions', () => {
    const m = model()
    expect(labels(m.items(TABS))).toEqual(['Pods', 'Media', 'Health', 'Apps', 'About Solid', 'Dev Tools'])
    expect(labels(m.items(BAR))).toEqual(['Matrix Chat', 'Mastodon', 'Bluesky', 'OpenStreetMap', 'Duck.ai', 'Search', 'Calendar'])
    expect(labels(m.items(MORE))).toEqual(['Customize', 'Settings', 'Theme', 'Text size', 'Restart dk'])
    expect(labels(m.items(TABS)[0].children!)).toEqual(['Data Kitchen Pod Browser', 'SolidOS Local', 'SolidOS Remote', 'PodOS Browser', 'Penny'])
  })

  it('has all 89 catalog entries: 66 links, 20 components, 3 commands', () => {
    const c = model().catalog(AVAILABLE)
    const n = (k: string) => c.filter((e) => e.kind === k).length
    expect([c.length, n('link'), n('component'), n('command')]).toEqual([89, 66, 20, 3])
    expect(c.every((e) => e.label && e.url)).toBe(true)
  })

  it('counts an entry named by its manifest as used', () => {
    const m = model()
    const e = m.catalog(AVAILABLE).find((x) => x.label === 'Solid World Videos')!
    expect(m.usage([TABS]).get(e.iri)).toEqual([MAIN_MENU + '#item'])
  })
})

describe('editing', () => {
  const extra = '\n:Pods-2 <https://example.org/note> "keep me". :Pods-2-Penny <https://example.org/why> [ rdfs:label "nested" ]. <https://example.org/other> a <https://example.org/Thing>.'

  it('round trip: load, change, save, load keeps unknown triples', async () => {
    const m = model(extra)
    const pods = MAIN_MENU + '#Pods-2'
    const penny = m.items(pods).find((i) => i.label === 'Penny')!
    m.move(pods, penny.key, pods, 0)
    m.rename(pods, 'My pods')
    const weather = m.catalog(AVAILABLE).find((e) => e.label === 'Weather')!
    m.add(BAR, weather.iri, 1)
    const text = await m.turtle(MAIN_MENU)
    const again = UiModel.from({ [CATALOG]: await m.turtle(CATALOG), [MAIN_MENU]: text })
    for (const d of again.missingDocs()) again.addDoc(d, shipped(d)!)
    expect(labels(again.items(TABS))[0]).toBe('My pods')
    expect(labels(again.items(pods))[0]).toBe('Penny')
    expect(labels(again.items(BAR)).slice(0, 3)).toEqual(['Matrix Chat', 'Weather', 'Mastodon'])
    expect(value(again.graph, sym(pods), 'https://example.org/note')).toBe('keep me')
    const why = again.graph.any(sym(MAIN_MENU + '#Pods-2-Penny'), sym('https://example.org/why'))
    expect(value(again.graph, why, NS.rdfs + 'label')).toBe('nested')
    expect(again.graph.holds(sym('https://example.org/other'), undefined, sym('https://example.org/Thing'))).toBe(true)
    // Nothing else changed.
    const before = canon(parseTurtle(shipped(MAIN_MENU)! + extra, MAIN_MENU).statements)
    const after = canon(parseTurtle(text, MAIN_MENU).statements)
    const lost = before.filter((l) => !after.includes(l)).filter((l) => !l.includes('schema.org/position') && !l.includes('ui#label'))
    expect(lost).toEqual([])
  })

  it('moves between menus, refuses duplicates and cycles', () => {
    const m = model()
    const apps = MAIN_MENU + '#Apps'
    const health = MAIN_MENU + '#Health'
    const first = m.items(health)[0]
    const count = m.items(health).length
    m.move(health, first.key, apps, 2)
    expect(m.items(health).length).toBe(count - 1)
    expect(m.items(apps)[2].iri).toBe(first.iri)
    expect(m.graph.each(sym(apps), sym(NS.schema + 'itemListElement')).map((n: any) => value(m.graph, n, NS.schema + 'position')).map(Number).sort((x: number, y: number) => x - y)).toEqual(m.items(apps).map((_, i) => i + 1))
    expect(() => m.add(apps, first.iri)).toThrow(/already/)
    const place = m.items(TABS).find((i) => i.iri === apps)!
    expect(() => m.move(TABS, place.key, apps, 0)).toThrow(/into itself/)
  })

  it('moves an entry between files', async () => {
    const m = model()
    const theme = m.items(MORE).find((i) => i.label === 'Theme')!
    m.move(MORE, theme.key, BAR, 0)
    expect(labels(m.items(BAR))[0]).toBe('Theme')
    expect(labels(m.items(MORE))).not.toContain('Theme')
    expect(await m.turtle(MORE_MENU)).not.toMatch(/Theme/)
    expect(await m.turtle(MAIN_MENU)).toMatch(/Bar-Theme/)
  })

  it('adds and removes menus, and undoes by snapshot', () => {
    const m = model()
    const before = m.snapshot()
    const iri = m.addMenu(TABS, 'My tools', 1)
    m.add(iri, m.catalog(AVAILABLE)[0].iri)
    expect(labels(m.items(TABS))[1]).toBe('My tools')
    m.removeItem(TABS, m.items(TABS)[1].key)
    expect(m.has(iri)).toBe(false)
    const pods = m.items(TABS)[0]
    m.removeItem(TABS, pods.key)
    expect(m.has(pods.iri)).toBe(false)
    expect(m.catalog(AVAILABLE)).toHaveLength(89)
    m.restore(before)
    expect(canon(m.statementsOf(MAIN_MENU))).toEqual(canon(model().statementsOf(MAIN_MENU)))
  })

  it('handles unpositioned members and a menu that contains itself', () => {
    const uri = MAIN_MENU
    const m = UiModel.from({ [uri]: `@prefix : <#>. @prefix ui: <${NS.ui}>. @prefix schema: <${NS.schema}>.
      :Tabs a ui:Menu; ui:label "T"; schema:itemListElement :a, :b, :Tabs. :a a ui:Link; ui:label "A"; schema:url <https://a.example/>. :b a ui:Link; ui:label "B"; schema:url "https://b.example/".` })
    expect(m.items(TABS).map((i) => i.children?.length ?? i.label)).toEqual(['A', 'B', 0])
    m.move(TABS, m.items(TABS)[1].key, TABS, 0)
    expect(labels(m.items(TABS))).toEqual(['B', 'A', 'T'])
  })
})

describe('what an entry does', () => {
  const all = () => model().catalog(AVAILABLE)
  const find = (l: string) => all().find((e) => e.label === l)!

  it('opens links outside, commands from the allow list, bundled components as pages', () => {
    expect(resolve(find('Penny'), () => false)).toEqual({ do: 'web', url: 'https://penny.vincenttunru.com/', browser: false })
    expect(resolve(find('Theme'), () => false)).toEqual({ do: 'command', key: 'toggleTheme' })
    expect(resolve(find('Customize'), (id) => id === 'customize')).toEqual({ do: 'page', uri: 'kitchen:customize' })
    expect(resolve(find('SolidOS Chat'), () => false)).toEqual({ do: 'solidos', app: 'chat', doc: './solidos-apps/chat/index.ttl#this' })
    expect(resolve(find('Sign in'), () => false)).toEqual({ do: 'login' })
  })

  it('shows an entry as unavailable while its feature is missing', () => {
    expect(resolve(find('Weather'), () => false)).toMatchObject({ do: 'none', missing: true })
    expect(resolve(find('Weather'), (id) => id === 'weather')).toEqual({ do: 'page', uri: 'kitchen:weather' })
  })

  it('knows what to do with all 89 entries', () => {
    const bad = all().map((e) => [e.label, resolve(e, () => true)] as const).filter(([, t]) => t.do === 'none')
    expect(bad).toEqual([])
  })

  it('refuses unknown code, unknown commands and other schemes', () => {
    const e = find('Weather')
    expect(resolve({ ...e, url: 'https://evil.example/sol-weather.js' }, () => true)).toMatchObject({ do: 'none', reason: expect.stringContaining('evil.example') })
    expect(resolve({ ...e, url: 'https://data-kitchen.invalid/dk-pod/other/x-y.js' }, () => true).do).toBe('none')
    const c = find('Theme')
    expect(resolve({ ...c, url: COMMANDS + '#deleteEverything' }, () => true).do).toBe('none')
    expect(resolve({ ...c, url: 'https://evil.example/c.ttl#toggleTheme' }, () => true).do).toBe('none')
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'kitchen:settings', 'https://user:pw@example.org/']) expect(resolve({ ...find('Penny'), url }, () => true).do).toBe('none')
    expect(COMMAND_KEYS).toEqual(['toggleTheme', 'cycleFontSize', 'restartApp'])
  })

  it('puts link parameters into the address', () => {
    expect(resolve({ ...find('Penny'), params: [['url', 'https://x.example/'], ['class', 'big']] }, () => true)).toMatchObject({ url: 'https://penny.vincenttunru.com/?url=https%3A%2F%2Fx.example%2F' })
  })
})

const shapesOf = (uri: string) => graphOf(parseTurtle(shipped(uri)!, uri).statements)
const S = 'https://data-kitchen.invalid/node_modules/sol-components/shapes/'
const P = 'https://data-kitchen.invalid/dk-pod/dk/plugins/'

describe('SHACL', () => {
  it('accepts the shipped menus and catalog, and names what is wrong in a bad one', async () => {
    const m = model()
    const shell = 'https://data-kitchen.invalid/dk-pod/dk/ui-data/data-kitchen-shell.ttl'
    m.addDoc(shell, shipped(shell)!)
    const v = validator(shapesOf(UI_SHAPES))
    expect(await v.all(m.graph)).toEqual([])
    const e = m.catalog(AVAILABLE).find((x) => x.label === 'Penny')!
    m.graph.removeMatches(sym(e.iri), sym(NS.ui + 'label'))
    const problems = await v.node(m.graph, e.iri, UI_SHAPES + '#PluginShape')
    expect(problems.some((p) => p.path === NS.ui + 'label' && p.constraint === 'MinCount')).toBe(true)
  })

  const cases: [string, string, string, string[]][] = [
    ['weather', S + 'weather-settings.shacl', P + 'weather/weather-settings.ttl#Settings', ['decimal', 'decimal', 'text', 'choice', 'integer']],
    ['clock', S + 'time-settings.shacl', P + 'time/time-settings.ttl#Settings', ['text']],
    ['calendar', S + 'calendar-settings.shacl', P + 'calendar/calendar-settings.ttl#All', ['iri', 'choice', 'integer', 'integer']],
    ['search', S + 'search-engines.shacl', P + 'search/search-engines.ttl#SearchEngines', ['text', 'record']],
  ]
  for (const [name, shapeDoc, subject, kinds] of cases) {
    it(`makes the ${name} form and writes only what changed`, async () => {
      const shapes = shapesOf(shapeDoc)
      const vocab = shapesOf(UI_VOCAB)
      const doc = subject.split('#')[0]
      const data = shapesOf(doc)
      const shape = shapeFor(shapes, data, subject)!
      expect(shape).toBeTruthy()
      const fields = fieldsOf(shapes, shape, [vocab, data])
      expect(fields.map((f) => f.kind)).toEqual(kinds)
      const v = validator(shapes)
      const withVocab = () => [...data.statements, ...vocab.statements]
      expect(await v.node(withVocab(), subject, shape)).toEqual([])
      const before = canon(data.statements)
      writeDraft(data, readDraft(data, subject, fields), fields, doc)
      expect(canon(data.statements)).toEqual(before)
    })
  }

  it('rejects bad weather settings field by field', async () => {
    const shapes = shapesOf(cases[0][1])
    const vocab = shapesOf(UI_VOCAB)
    const [, , subject] = cases[0]
    const data = shapesOf(subject.split('#')[0])
    const shape = shapeFor(shapes, data, subject)!
    const fields = fieldsOf(shapes, shape, [vocab])
    const d = readDraft(data, subject, fields)
    const lat = fields[0].path
    const place = fields[2].path
    d.values[lat] = [{ text: 'north' }]
    d.values[place] = [{ text: ' ' }]
    writeDraft(data, d, fields, subject.split('#')[0])
    const problems = await validator(shapes).node([...data.statements, ...vocab.statements], subject, shape)
    expect(problems.map((p) => [p.path, p.constraint]).sort()).toEqual([[place, 'MinCount'], [lat, 'Datatype']].sort())
    expect(fields[3].choices.map((c) => c.label).sort()).toEqual(['Celsius', 'Fahrenheit'])
  })

  it('edits ordered records and keeps their unknown triples', async () => {
    const [, shapeDoc, subject] = cases[3]
    const doc = subject.split('#')[0]
    const shapes = shapesOf(shapeDoc)
    const data = graphOf(parseTurtle(shipped(doc)! + '\n<#wp> <https://example.org/x> "keep".', doc).statements)
    const fields = fieldsOf(shapes, shapeFor(shapes, data, subject)!)
    const d = readDraft(data, subject, fields)
    const list = fields[1]
    const engines = d.values[list.path] as { record: any }[]
    const title = list.fields.find((f) => f.name === 'Title')!.path
    const template = list.fields.find((f) => f.name === 'URL template')!.path
    expect(engines.map((e) => e.record.values[title][0].text).slice(0, 3)).toEqual(['DuckDuckGo', 'Google', 'Wikipedia'])
    engines.unshift(engines.splice(2, 1)[0])
    engines.splice(2, 1) // Google
    const fresh = emptyRecord(list.fields)
    fresh.values[title] = [{ text: 'Ecosia' }]
    fresh.values[template] = [{ text: 'https://www.ecosia.org/search?q={query}' }]
    engines.push({ record: fresh })
    writeDraft(data, d, fields, doc)
    expect(await validator(shapes).node(data, subject, shapeFor(shapes, data, subject)!)).toEqual([])
    const m = UiModel.from({ [doc]: await UiModelTurtle(data, doc) })
    const again = readDraft(m.graph, subject, fields).values[list.path] as { record: any }[]
    const names = again.map((e) => e.record.values[title][0].text)
    expect(names).toHaveLength(9)
    expect([names[0], names[1], names[8]]).toEqual(['Wikipedia', 'DuckDuckGo', 'Ecosia'])
    expect(value(m.graph, sym(doc + '#wp'), 'https://example.org/x')).toBe('keep')
    expect(m.graph.any(sym(doc + '#google'))).toBeFalsy()
  })

  it('makes the plugin form with the address rule of its kind', () => {
    const shapes = shapesOf(UI_SHAPES)
    const names = (kind: string) => fieldsOf(shapes, UI_SHAPES + '#PluginShape', [], (p) => (p === NS.schema + 'additionalType' ? NS.ui + kind : null)).map((f) => f.name)
    expect(names('Link')).toEqual(expect.arrayContaining(['label', 'url', 'icon', 'attribute', 'description', 'publisher']))
    expect(names('Component')).toContain('module URL')
    expect(names('Command')).toContain('command URL')
  })
})

async function UiModelTurtle(data: any, doc: string): Promise<string> {
  const { toTurtle } = await import('../src/features/plugins/rdf')
  return toTurtle(doc, data.statements, {})
}
