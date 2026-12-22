/**
 * The settings as Turtle, in the vocabularies of both originals:
 *  - archived Data Kitchen (config.ttl): terms of the document itself (:localBase, :windowWidth, :bookmarks …)
 *  - current Data Kitchen (data-kitchen-settings.ttl): ui:colorScheme, ui:fontSize, schema:ItemList of issuers and pod locations
 * Exports hold no passwords, tokens or accounts. Imports are checked value by value, and settings
 * that decide who may do what (local pod owner, trusted providers, panes, programs) are never taken over.
 */
import type { AppConfig, Bookmark, Issuer } from '../../core/config'
import { isInternal } from '../../core/uri'
import type { PodLocation } from '../accounts/routing'
import { TEXT_SIZES, sizeOf, type TextSize } from '../appearance/sizes'
import type { StatementLike, TermLike } from '../graph/model'

const UI = 'http://www.w3.org/ns/ui#'
const SCHEMA = 'http://schema.org/'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const SCHEMES: Record<AppConfig['appearance'], string> = { system: 'SystemColorScheme', light: 'LightColorScheme', dark: 'DarkColorScheme' }
const FONTS: Record<TextSize, string> = { small: 'SmallFont', medium: 'MediumFont', large: 'LargeFont' }
type Start = 'tabs' | 'last' | 'home'

export interface Geometry { x: number; y: number; width: number; height: number }
export interface Extras { window?: Geometry | null; editors?: { name: string; path: string }[] }

const lit = (s: string) => '"' + s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/[\u0000-\u001f\u007f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '"'
/** An address without the user name and password it may contain. */
function noLogin(uri: string): string {
  return uri.replace(/^(https?:\/\/)[^/?#@]*@/i, '$1')
}
const iri = (s: string) => '<' + noLogin(s).replace(/[\u0000-\u0020<>"{}|^`\\]/g, (c) => encodeURIComponent(c)) + '>'

export function toTurtle(c: AppConfig, extras: Extras = {}): string {
  const g = extras.window
  const set: string[] = [
    `ui:colorScheme ui:${SCHEMES[c.appearance]}`,
    `ui:fontSize ui:${FONTS[sizeOf(c.textZoom)]}`,
    `:textZoom ${c.textZoom.toFixed(2)}`,
    `:home ${lit(noLogin(c.home))}`,
    `:startWith ${lit(c.restoreTabs ? 'tabs' : c.reopenLast ? 'last' : 'home')}`,
    `:localBase ${lit(noLogin(c.localBaseOverride))}`,
    `:remoteBase ${lit(noLogin(c.remoteBase))}`,
  ]
  if (g) set.push(`:windowTop ${Math.round(g.y)}`, `:windowLeft ${Math.round(g.x)}`, `:windowWidth ${Math.round(g.width)}`, `:windowHeight ${Math.round(g.height)}`)
  const blocks: string[] = []
  const many = <T>(items: T[], prop: string, name: string, body: (t: T) => string[]) => {
    if (!items.length) return
    set.push(`${prop} ${items.map((_, i) => `:${name}${i + 1}`).join(', ')}`)
    items.forEach((t, i) => blocks.push(`:${name}${i + 1}\n    ${body(t).join(';\n    ')}.`))
  }
  many(c.bookmarks, ':bookmarks', 'bmark', (b, ) => [`:label ${lit(b.label)}`, `:uri ${lit(noLogin(b.uri))}`])
  many(extras.editors ?? [], ':editors', 'editor', (e) => [`:name ${lit(e.name)}`, `:path ${lit(e.path)}`])
  const list = (id: string, title: string, short: string, items: { name: string; uri: string }[]) => {
    blocks.push(`:${id}\n    a schema:ItemList;\n    schema:name ${lit(title)}${items.length ? `;\n    schema:itemListElement ${items.map((_, i) => `:${short}${i + 1}`).join(', ')}` : ''}.`)
    items.forEach((x, i) => blocks.push(`:${short}${i + 1}\n    a schema:ListItem;\n    schema:item ${iri(x.uri)};\n    schema:name ${lit(x.name)};\n    schema:position ${i + 1}.`))
  }
  list('Issuers', 'Sign-in issuers', 'iss', c.issuers)
  list('Locations', 'Pod locations', 'loc', c.podLocations)
  return `@prefix : <#>.
@prefix ui: <${UI}>.
@prefix schema: <${SCHEMA}>.
@prefix foaf: <http://xmlns.com/foaf/0.1/>.
@prefix wd: <http://www.wikidata.org/entity/>.

# Settings of Data Kitchen. Contains no passwords and no login data.
<> a wd:Q1193846; foaf:primaryTopic :Settings.

:Settings
    ${set.join(';\n    ')}.

${blocks.join('\n\n')}
`
}

export interface Import {
  /** Only what the file sets, checked. */
  patch: Partial<AppConfig>
  window: { width: number; height: number; x?: number; y?: number } | null
  /** What changes, for the preview. */
  changes: { label: string; from: string; to: string }[]
  /** What is left out and why. */
  problems: string[]
}

const MAX_ITEMS = 500

export function fromTurtle(sts: StatementLike[], doc: string, now: AppConfig): Import {
  const out: Import = { patch: {}, window: null, changes: [], problems: [] }
  const problem = (s: string) => { if (!out.problems.includes(s)) out.problems.push(s) }
  const D = doc.replace(/#.*$/, '') + '#'
  const S = D + 'Settings'
  const k = (t: TermLike) => t.termType + t.value
  const all = (s: string, ...p: string[]) => sts.filter((x) => x.subject.value === s && p.includes(x.predicate.value)).map((x) => x.object)
  const one = (s: string, what: string, ...p: string[]): TermLike | null => {
    const v = [...new Map(all(s, ...p).map((t) => [k(t), t])).values()]
    if (v.length > 1) { problem(`${what}: several values, so none was used.`); return null }
    return v[0] ?? null
  }
  const text = (s: string, what: string, max: number, ...p: string[]): string | null => {
    const t = one(s, what, ...p)
    if (!t) return null
    if (t.termType !== 'Literal' && t.termType !== 'NamedNode') { problem(`${what}: not a text.`); return null }
    const v = t.value.trim()
    if (v.length > max || /[\u0000-\u001f]/.test(v)) { problem(`${what}: not a usable text.`); return null }
    return v
  }
  const change = <K extends keyof AppConfig>(key: K, label: string, value: AppConfig[K], show: (v: AppConfig[K]) => string) => {
    if (JSON.stringify(now[key]) === JSON.stringify(value)) return
    out.patch[key] = value
    out.changes.push({ label, from: show(now[key]), to: show(value) })
  }
  if (!sts.some((x) => x.subject.value === S)) {
    problem('The file has no :Settings, so it is not a Data Kitchen settings file.')
    return out
  }
  if (sts.some((x) => x.predicate.value === D + 'password')) problem('Passwords in the file were ignored. Data Kitchen never stores passwords in its settings.')

  const scheme = one(S, 'Appearance', UI + 'colorScheme')
  if (scheme) {
    const a = (Object.keys(SCHEMES) as AppConfig['appearance'][]).find((x) => UI + SCHEMES[x] === scheme.value)
    if (a) change('appearance', 'Appearance', a, String); else problem(`Appearance: unknown value ${scheme.value}.`)
  }
  const font = one(S, 'Text size', UI + 'fontSize')
  const zoom = one(S, 'Text zoom', D + 'textZoom')
  const size = font && (Object.keys(FONTS) as TextSize[]).find((x) => UI + FONTS[x] === font.value)
  if (font && !size) problem(`Text size: unknown value ${font.value}.`)
  if (zoom) {
    const z = Number(zoom.value)
    if (!Number.isFinite(z) || z < 0.7 || z > 2) problem('Text zoom: must be between 0.7 and 2.')
    // Edited by hand or by the original, which only knows the three sizes: the named size wins.
    else change('textZoom', 'Text size', size && sizeOf(z) !== size ? TEXT_SIZES[size] : z, (v) => `${Math.round(v * 100)}%`)
  } else if (size) change('textZoom', 'Text size', TEXT_SIZES[size], (v) => `${Math.round(v * 100)}%`)

  const web = (what: string, v: string | null): string | null => {
    if (v === null) return null
    if (v === '') return ''
    try {
      const u = new URL(v)
      if (/^https?:$/.test(u.protocol)) {
        if (u.username || u.password) problem(`${what}: the login in the address was removed.`)
        return noLogin(v)
      }
    } catch { /* below */ }
    problem(`${what}: “${v.slice(0, 80)}” is not an http or https address.`)
    return null
  }
  const none = (v: string) => v || '(none)'
  const home = text(S, 'Home page', 2000, D + 'home')
  if (home) { const h = isInternal(home) ? home : web('Home page', home); if (h) change('home', 'Home page', h, none) }
  const remote = web('Remote base', text(S, 'Remote base', 2000, D + 'remoteBase'))
  if (remote !== null) change('remoteBase', 'Remote base', remote, none)
  const local = web('Local base', text(S, 'Local base', 2000, D + 'localBase'))
  if (local !== null) change('localBaseOverride', 'Local base', local, (v) => v || '(the local pod)')
  const start = text(S, 'Start page', 20, D + 'startWith')
  if (start !== null) {
    if (!['tabs', 'last', 'home'].includes(start)) problem(`Start page: unknown value “${start}”.`)
    else {
      const cur: Start = now.restoreTabs ? 'tabs' : now.reopenLast ? 'last' : 'home'
      if (cur !== start) {
        out.patch.restoreTabs = start === 'tabs'
        out.patch.reopenLast = start !== 'home'
        const names: Record<string, string> = { tabs: 'open tabs', last: 'last visited page', home: 'home page' }
        out.changes.push({ label: 'When the app starts', from: names[cur], to: names[start] })
      }
    }
  }

  const int = (what: string, ...p: string[]) => {
    const t = one(S, what, ...p)
    if (!t) return null
    const n = Number(t.value)
    if (t.value.trim() === '' || !Number.isFinite(n) || Math.abs(n) > 100000) { problem(`${what}: not a number.`); return null }
    return Math.round(n)
  }
  const w = int('Window width', D + 'windowWidth', SCHEMA + 'width')
  const h = int('Window height', D + 'windowHeight', SCHEMA + 'height')
  const x = int('Window left', D + 'windowLeft', UI + 'windowX')
  const y = int('Window top', D + 'windowTop', UI + 'windowY')
  if (w !== null && h !== null) {
    if (w < 200 || h < 200) problem('Window: too small, so the size was not used.')
    // The original: a negative position centres the window.
    else out.window = { width: w, height: h, ...(x !== null && y !== null && x >= 0 && y >= 0 ? { x, y } : {}) }
  } else if (w !== null || h !== null) problem('Window: width and height are both needed.')

  const nodes = (p: string) => all(S, D + p).slice(0, MAX_ITEMS)
  const marks = nodes('bookmarks').sort(byName)
  if (marks.length) {
    const list: Bookmark[] = []
    for (const m of marks) {
      const uri = text(m.value, 'Bookmark', 2000, D + 'uri')
      if (!uri) { problem('A bookmark without an address was left out.'); continue }
      if (!/^(https?:\/\/|\.\/|\/(?!\/)|~|@[\w-]|kitchen:)/i.test(uri)) { problem(`Bookmark “${uri.slice(0, 80)}” was left out: this kind of address does not work here.`); continue }
      list.push({ id: now.bookmarks.find((b) => b.uri === uri)?.id ?? `bm-import-${list.length + 1}`, label: text(m.value, 'Bookmark', 300, D + 'label') || uri, uri: noLogin(uri) })
    }
    const ids = new Set<string>()
    for (const b of list) { while (ids.has(b.id)) b.id += 'x'; ids.add(b.id) }
    const bare = (l: Bookmark[]) => JSON.stringify(l.map((b) => [b.label, b.uri]))
    if (list.length && bare(list) !== bare(now.bookmarks)) change('bookmarks', 'Bookmarks', list, (l) => `${l.length}: ${l.map((b) => b.label).join(', ')}`)
  }

  const items = (id: string, what: string): { name: string; uri: string }[] | null => {
    const heads = all(D + id, SCHEMA + 'itemListElement', 'https://schema.org/itemListElement')
    if (!heads.length) return null
    const pos = (t: TermLike) => Number(all(t.value, SCHEMA + 'position')[0]?.value ?? 1e9)
    return heads.slice(0, MAX_ITEMS).sort((a, b) => pos(a) - pos(b)).flatMap((t) => {
      const uri = web(what, text(t.value, what, 2000, SCHEMA + 'item'))
      return uri ? [{ uri, name: text(t.value, what, 200, SCHEMA + 'name') || new URL(uri).host }] : []
    })
  }
  const names = (l: { name: string }[]) => `${l.length}: ${l.map((i) => i.name).join(', ')}`
  let issuers: Issuer[] | null = items('Issuers', 'Sign-in issuer')
  const old = nodes('identities').sort(byName).flatMap((t) => { const uri = web('Login identity', text(t.value, 'Login identity', 2000, D + 'idp')); return uri ? [{ uri, name: new URL(uri).host }] : [] })
  if (!issuers && old.length) issuers = [...now.issuers, ...old.filter((o) => !now.issuers.some((i) => slash(i.uri) === slash(o.uri)))]
  if (issuers?.length) {
    const same = issuers.length === now.issuers.length && issuers.every((i, n) => slash(i.uri) === slash(now.issuers[n].uri) && i.name === now.issuers[n].name)
    if (!same) change('issuers', 'Sign-in issuers', issuers.filter((i, n, l) => l.findIndex((o) => slash(o.uri) === slash(i.uri)) === n), names)
  }
  const locs = items('Locations', 'Pod location')
  if (locs?.length) {
    // Which account answers a pod is this Mac's business, so it is kept, never imported.
    change('podLocations', 'Pod locations', locs.map((l): PodLocation => { const o = now.podLocations.find((p) => p.uri === l.uri); return o?.account ? { uri: l.uri, name: l.name, account: o.account } : { uri: l.uri, name: l.name } }), names)
  }
  const eds = nodes('editors').map((t) => text(t.value, 'Editor', 300, D + 'name')).filter(Boolean)
  if (eds.length) problem(`External editors (${eds.join(', ')}) are not taken from a file. Add them yourself under External editors.`)
  if (all(S, UI + 'proxy').length) problem('The proxy address was ignored: this app has its own way to reach servers without CORS.')
  if (all(S, D + 'updates').length || all(S, D + 'devTools').length) problem('The start-up options “updates” and “devTools” do not exist here.')
  return out
}
const slash = (u: string) => u.replace(/\/+$/, '')
function byName(a: TermLike, b: TermLike) {
  return a.value.localeCompare(b.value, 'en', { numeric: true })
}
