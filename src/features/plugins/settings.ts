/**
 * Plugin settings: Data Kitchen's settings files, edited through their SHACL shapes. The pages of
 * this app keep their own document (media.json); a form shows what is in there and writes both, so
 * a change always takes effect and the Turtle file stays usable by Data Kitchen.
 */
import { validTemplate, validZone, type MediaDoc } from '../media/model'
import { safeHttpUrl } from '../media/net'
import { paramUri, shipped, storagePath, UI_VOCAB } from './files'
import { fieldsOf, emptyRecord, readDraft, shapeFor, writeDraft, type Draft, type Field, type Value } from './form'
import { docOf, graphOf, NS, parseTurtle, SOL, toTurtle, type Graph } from './rdf'
import type { Problem, Validator } from './shacl'

const GEO = 'http://www.w3.org/2003/01/geo/wgs84_pos#'
const S = NS.schema
const TEMPLATE = 'http://www.w3.org/ns/hydra/core#template'
const LIST = S + 'itemListElement'

type Patch = Partial<MediaDoc>
export interface SettingsForm {
  id: string
  title: string
  subject: string
  shapes: string
  /** Properties this app uses. The others stay in the file as they are. */
  uses: string[]
  /** Copy the app's current settings into the draft. */
  show: (d: Draft, media: MediaDoc, fields: Field[]) => void
  /** The app's settings for a (valid) draft. */
  apply: (d: Draft, media: MediaDoc) => Patch
  /** Rules the shape only describes in words. */
  check?: (d: Draft) => Omit<Problem, 'node' | 'value'>[]
}

const text = (d: Draft, p: string): string => { const v = d.values[p]?.[0]; return v ? ('iri' in v ? v.iri : 'text' in v ? v.text.trim() : '') : '' }
const set = (d: Draft, p: string, v: Value[]) => { d.values[p] = v }
const file = (p: string) => paramUri('/dk-pod/dk/plugins/' + p)
const TITLE = NS.dct + 'title'

export const FORMS: SettingsForm[] = [
  {
    id: 'weather', title: 'Weather', subject: file('weather/weather-settings.ttl#Settings'), shapes: SOL + 'shapes/weather-settings.shacl',
    uses: [GEO + 'lat', GEO + 'long', S + 'addressLocality', NS.ui + 'temperatureUnit'],
    show(d, m) {
      if (m.weather.place) {
        set(d, GEO + 'lat', [{ text: String(m.weather.place.lat) }])
        set(d, GEO + 'long', [{ text: String(m.weather.place.lon) }])
        set(d, S + 'addressLocality', [{ text: m.weather.place.name }])
      }
      set(d, NS.ui + 'temperatureUnit', [{ iri: NS.ui + (m.weather.units === 'fahrenheit' ? 'Fahrenheit' : 'Celsius') }])
    },
    apply: (d) => ({
      weather: {
        place: { name: text(d, S + 'addressLocality'), lat: Number(text(d, GEO + 'lat')), lon: Number(text(d, GEO + 'long')) },
        units: text(d, NS.ui + 'temperatureUnit').endsWith('Fahrenheit') ? 'fahrenheit' : 'celsius',
      },
    }),
    check: (d) => [[GEO + 'lat', 90], [GEO + 'long', 180]].filter(([p, max]) => Math.abs(Number(text(d, p as string))) > (max as number))
      .map(([p, max]) => ({ path: p as string, constraint: 'Range', message: `This must be between -${max} and ${max}.` })),
  },
  {
    id: 'clock', title: 'World clock', subject: file('time/time-settings.ttl#Settings'), shapes: SOL + 'shapes/time-settings.shacl',
    uses: [S + 'timezone'],
    show(d, m) { if (m.clocks[0]) set(d, S + 'timezone', [{ text: m.clocks[0] }]) },
    // The page can show more clocks than Data Kitchen's one; the form edits the first.
    apply: (d, m) => { const z = text(d, S + 'timezone'); return { clocks: [z, ...m.clocks.slice(1).filter((x) => x !== z)] } },
    check: (d) => (validZone(text(d, S + 'timezone')) ? [] : [{ path: S + 'timezone', constraint: 'Zone', message: `“${text(d, S + 'timezone')}” is not a known time zone.` }]),
  },
  {
    id: 'calendar', title: 'Calendar', subject: file('calendar/calendar-settings.ttl#All'), shapes: SOL + 'shapes/calendar-settings.shacl',
    uses: [NS.dct + 'source'],
    show(d, m) { if (m.calendars) set(d, NS.dct + 'source', m.calendars.map((c) => ({ iri: c.url }))) },
    apply(d, m) {
      const urls = d.values[NS.dct + 'source'].map((v) => ('iri' in v ? v.iri : 'text' in v ? v.text : '').trim()).filter(Boolean)
      return { calendars: [...new Set(urls)].map((url) => ({ url, label: m.calendars?.find((c) => c.url === url)?.label ?? new URL(url).hostname })) }
    },
    check: (d) => (d.values[NS.dct + 'source'].some((v) => { const u = 'iri' in v ? v.iri : 'text' in v ? v.text : ''; return u.trim() && !safeHttpUrl(u) })
      ? [{ path: NS.dct + 'source', constraint: 'Address', message: 'Only http and https addresses can be loaded.' }] : []),
  },
  {
    id: 'search', title: 'Search engines', subject: file('search/search-engines.ttl#SearchEngines'), shapes: SOL + 'shapes/search-engines.shacl',
    uses: [LIST],
    show(d, m, fields) {
      if (!m.engines) return
      const inner = fields.find((f) => f.path === LIST)!.fields
      const known = d.values[LIST] as { record: Draft }[]
      set(d, LIST, m.engines.map((e) => {
        const r = known.find((k) => text(k.record, TEMPLATE) === e.template || k.record.id.endsWith('#' + e.id))?.record ?? emptyRecord(inner)
        return { record: { ...r, values: { ...r.values, [TITLE]: [{ text: e.label }], [TEMPLATE]: [{ text: e.template }] } } }
      }))
    },
    apply: (d) => ({
      engines: (d.values[LIST] as { record: Draft }[]).map(({ record: r }, i) => ({ id: r.id.split('#')[1] ?? `engine-${i + 1}`, label: text(r, TITLE), template: text(r, TEMPLATE) })),
    }),
    check: (d) => ((d.values[LIST] as { record: Draft }[]).every(({ record: r }) => validTemplate(text(r, TEMPLATE)))
      ? [] : [{ path: LIST, constraint: 'Template', message: 'Every address needs to start with https:// and contain {query}, where the search words go.' }]),
  },
]

export interface OpenForm { form: SettingsForm; fields: Field[]; draft: Draft; notUsed: string[]; graph: Graph; prefixes: Record<string, string>; shapes: Graph; vocab: Graph; shape: string }

export function openForm(form: SettingsForm, saved: string | null, media: MediaDoc): OpenForm {
  const doc = docOf(form.subject)
  const load = (uri: string) => graphOf(parseTurtle(shipped(uri)!, uri).statements)
  const shapes = load(form.shapes)
  const vocab = load(UI_VOCAB)
  const parsed = parseTurtle(saved ?? shipped(doc)!, doc)
  const graph = graphOf(parsed.statements)
  const shape = shapeFor(shapes, graph, form.subject)
  if (!shape) throw new Error(`The settings file has no ${form.subject.split('#')[1]}`)
  const all = fieldsOf(shapes, shape, [vocab])
  const fields = all.filter((f) => form.uses.includes(f.path)).map((f) => (f.path === NS.ui + 'temperatureUnit' ? { ...f, max: 1, hint: null } : f))
  const draft = readDraft(graph, form.subject, fields)
  form.show(draft, media, fields)
  return { form, fields, draft, notUsed: all.filter((f) => !form.uses.includes(f.path)).map((f) => f.name), graph, prefixes: parsed.prefixes, shapes, vocab, shape }
}

/** Validate a draft against the whole shape. With no problems, returns the new file and app settings. */
export async function saveForm(o: OpenForm, draft: Draft, media: MediaDoc, make: (shapes: Graph) => Validator): Promise<{ problems: Problem[] } | { problems: []; path: string; turtle: string; patch: Patch }> {
  const doc = docOf(o.form.subject)
  const graph = graphOf(o.graph.statements.slice())
  const d = structuredClone(draft)
  writeDraft(graph, d, o.fields, doc)
  const problems = await make(o.shapes).node([...graph.statements, ...o.vocab.statements], o.form.subject, o.shape)
  if (!problems.length) for (const p of o.form.check?.(d) ?? []) problems.push({ ...p, node: o.form.subject, value: null })
  if (problems.length) return { problems }
  return { problems: [], path: storagePath(doc)!, turtle: await toTurtle(doc, graph.statements, o.prefixes), patch: o.form.apply(d, media) }
}
