import { describe, expect, it } from 'vitest'
import { Store } from 'oxigraph'
import { clampZoom, defaultConfig, normalizeConfig, startPage, normalizeState } from '../src/core/config'
import { fromTurtle, toTurtle } from '../src/features/settings-rdf/model'
import type { StatementLike } from '../src/features/graph/model'
import { sizeOf } from '../src/features/appearance/sizes'

const DOC = 'https://x/settings.ttl'
const read = (ttl: string, now = defaultConfig()) => {
  const s = new Store()
  s.load(ttl, { format: 'text/turtle', base_iri: DOC })
  return fromTurtle(s.match(null, null, null, null).map((q) => ({ subject: q.subject, predicate: q.predicate, object: q.object })) as StatementLike[], DOC, now)
}
const P = '@prefix : <#>. @prefix ui: <http://www.w3.org/ns/ui#>. @prefix schema: <http://schema.org/>.\n'

describe('export', () => {
  const c = { ...defaultConfig(), appearance: 'dark' as const, textZoom: 1.1, home: 'https://me:secret@h/', podLocations: [{ uri: 'https://p/', name: 'P "q"\n', account: 'https://private-account/#me' }] }
  const ttl = toTurtle(c, { window: { x: 10.4, y: 20, width: 1200, height: 800 }, editors: [{ name: 'Zed', path: '/Applications/Zed.app' }] })
  it('comes back complete', () => {
    const i = read(ttl)
    expect(i.patch).toMatchObject({ appearance: 'dark', textZoom: 1.1, home: 'https://h/', podLocations: [{ uri: 'https://p/', name: 'P "q"' }] })
    expect(i.window).toEqual({ width: 1200, height: 800, x: 10, y: 20 })
    expect(i.problems.join()).toMatch(/External editors \(Zed\)/)
    expect(read(toTurtle(defaultConfig()))).toMatchObject({ patch: {}, changes: [], problems: [] })
  })
  it('holds no secrets', () => {
    expect(ttl).not.toMatch(/secret|private-account|password:|token/i)
    expect(ttl).not.toMatch(/ownerWebId|trustedIssuers|panes|lastIssuer/)
  })
})

describe('import', () => {
  it('reads a file of the archived Data Kitchen', () => {
    const i = read(P + `:Settings :updates true; :windowWidth 800; :windowHeight 600; :windowLeft -1; :windowTop -1; :remoteBase "https://r/"; :bookmarks :bmark10, :bmark2, :bmark1; :identities :i1; :editors :e1.
      :bmark1 :label "One"; :uri "./public/". :bmark2 :label "Two"; :uri "app://bfs/x". :bmark10 :label "Ten"; :uri "@ldp".
      :i1 :username "ada"; :idp "https://idp.example/"; :password "hunter2". :e1 :name "vi"; :path "/usr/bin/vi".`)
    expect(i.patch.bookmarks!.map((b) => b.label)).toEqual(['One', 'Ten'])
    expect(i.patch.remoteBase).toBe('https://r/')
    expect(i.patch.issuers!.at(-1)).toEqual({ uri: 'https://idp.example/', name: 'idp.example' })
    expect(i.window).toEqual({ width: 800, height: 600 })
    expect(i.problems.join('\n')).toMatch(/Passwords.*ignored/)
    expect(i.problems.join('\n')).toMatch(/app:\/\/bfs/)
    expect(JSON.stringify(i)).not.toMatch(/hunter2|usr\/bin/)
  })
  it('reads a file of the current Data Kitchen', () => {
    const i = read(P + `:Settings ui:colorScheme ui:LightColorScheme; ui:fontSize ui:LargeFont; ui:proxy "http://localhost:8001/proxy?uri=".
      :Issuers a schema:ItemList; schema:itemListElement :b, :a. :a schema:item <https://one/>; schema:name "One"; schema:position 1. :b schema:item <https://two/>; schema:position 2.`)
    expect(i.patch).toMatchObject({ appearance: 'light', textZoom: 1.2, issuers: [{ name: 'One' }, { name: 'two' }] })
  })
  it('refuses bad values and never touches what decides about access', () => {
    const now = defaultConfig()
    const i = read(P + `:Settings ui:colorScheme ui:Pink; :textZoom 40; :home "javascript:alert(1)"; :remoteBase "file:///etc/"; :windowWidth 5; :windowHeight "x"; :startWith "never"; :localBase "https://a/", "https://b/";
      :ownerWebId "https://evil/#me"; :trustedIssuers "https://evil/"; :panes "https://evil/x.js".`)
    expect(i.patch).toEqual({})
    expect(i.window).toBeNull()
    expect(i.problems.length).toBeGreaterThanOrEqual(7)
    expect(normalizeConfig({ ...now, ...i.patch })).toEqual(now)
  })
  it('rejects other documents', () => { expect(read(P + ':x :y :z.').problems[0]).toMatch(/not a Data Kitchen settings file/) })
})

describe('appearance and start', () => {
  it('limits the text size', () => {
    expect(clampZoom(9)).toBe(2); expect(clampZoom(0)).toBe(0.7); expect(clampZoom('x')).toBe(1); expect(clampZoom(1.1000001)).toBe(1.1)
    expect(sizeOf(0.8)).toBe('small'); expect(sizeOf(1.05)).toBe('medium'); expect(sizeOf(2)).toBe('large')
  })
  it('starts with the last visited page if wanted', () => {
    const c = { ...defaultConfig(), restoreTabs: false }
    const st = normalizeState({ recent: [{ uri: 'https://last/', title: 'L', visited: 1 }] })
    expect(startPage(c, st)).toBe('https://last/')
    expect(startPage({ ...c, reopenLast: false }, st)).toBe(c.home)
    expect(startPage(c, normalizeState({}))).toBe(c.home)
  })
})
