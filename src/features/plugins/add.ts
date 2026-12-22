/** Adding a plugin: from the address of a web app, or from a manifest in Turtle. */
import { responseFromPayload } from '../../core/fetchRouter'
import { backend } from '../../backend'
import { UiModel, type Entry } from './model'
import { DK, graphOf, lit, NS, sym, type Graph } from './rdf'
import { resolve } from './resolve'

export interface Found { graph: Graph; subject: string; entry: Entry; source: string | null }

const NEW = DK + 'plugins/new-plugin.ttl'
const KINDS = ['Plugin', 'Link', 'Component', 'Command'].map((k) => NS.ui + k)

export function looksLikeManifest(text: string): boolean {
  return /^\s*(@prefix|@base|PREFIX|BASE|#|<|\[)/i.test(text) || text.trim().includes('\n')
}

/** Read a manifest. Refuses code from unknown places and unknown commands, with the reason. */
export function fromManifest(text: string, source: string | null, hasFeature: (id: string) => boolean): Found {
  // Relative addresses in a manifest from the web belong to that place, so a component it names
  // can never pass for a bundled one.
  const uri = source ?? NEW
  let m: UiModel
  try { m = UiModel.from({ [uri]: text }) } catch (e) { throw new Error(`This is not valid Turtle. ${(e as Error).message}`) }
  const subjects = [...new Set<string>(KINDS.flatMap((k) => m.graph.each(undefined, sym(NS.rdf + 'type'), sym(k)).filter((n: any) => n.termType === 'NamedNode').map((n: any) => n.value)))]
  if (!subjects.length) throw new Error('No plugin found: the manifest needs a ui:Plugin with ui:label, schema:additionalType and schema:url.')
  if (subjects.length > 1) throw new Error(`The manifest describes ${subjects.length} plugins. Add them one at a time.`)
  const subject = subjects[0]
  // A bare ui:Link is as good as a ui:Plugin of that kind; the catalog keeps the latter form.
  const entry = m.entry(subject)
  if (!m.graph.any(sym(subject), sym(NS.schema + 'additionalType')) && entry.kind !== 'unknown') {
    m.graph.add(sym(subject), sym(NS.schema + 'additionalType'), sym(NS.ui + entry.kind[0].toUpperCase() + entry.kind.slice(1)), sym(uri))
  }
  if (!m.graph.holds(sym(subject), sym(NS.rdf + 'type'), sym(NS.ui + 'Plugin'))) m.graph.add(sym(subject), sym(NS.rdf + 'type'), sym(NS.ui + 'Plugin'), sym(uri))
  const t = resolve(entry, hasFeature)
  if (t.do === 'none' && !t.missing) throw new Error(t.reason)
  return { graph: m.graph, subject, entry: m.entry(subject), source }
}

export function linkDraft(d: { label: string; url: string; description?: string; icon?: string; publisher?: string }): Found {
  const g = graphOf([])
  const s = sym(NEW + '#new')
  const w = sym(NEW)
  g.add(s, sym(NS.rdf + 'type'), sym(NS.ui + 'Plugin'), w)
  g.add(s, sym(NS.schema + 'additionalType'), sym(NS.ui + 'Link'), w)
  g.add(s, sym(NS.schema + 'url'), sym(d.url), w)
  g.add(s, sym(NS.ui + 'label'), lit(d.label), w)
  if (d.description) g.add(s, sym(NS.schema + 'description'), lit(d.description), w)
  if (d.icon) g.add(s, sym(NS.ui + 'icon'), lit(d.icon), w)
  if (d.publisher) g.add(s, sym(NS.dct + 'publisher'), lit(d.publisher), w)
  const m = new UiModel()
  m.graph = g
  return { graph: g, subject: s.value, entry: m.entry(s.value), source: null }
}

/** Title, description, icon and site name of a web page. Only text is read; nothing in it runs. */
export function readPage(html: string, url: string): Found {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const meta = (n: string) => doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.getAttribute('content')?.trim() || ''
  const tidy = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n)
  const icon = [...doc.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute('href')).find((h) => h && !/^data:|\.svg(\?|$)/.test(h))
  let iconUrl = ''
  try { iconUrl = new URL(icon || '/favicon.ico', url).href } catch { /* none */ }
  return linkDraft({
    url,
    label: tidy(meta('og:site_name') || doc.title.split(/\s[|–—·-]\s/)[0] || new URL(url).host, 60),
    description: tidy(meta('description') || meta('og:description'), 200),
    icon: /^https?:/.test(iconUrl) ? iconUrl : '',
  })
}

function refuseCode(url: string): never {
  throw new Error(`This is a program, not a web app. It would run inside Data Kitchen, where it could use your login and your pod. Data Kitchen runs only components that are bundled with it, so ${new URL(url).host} cannot add one.`)
}

export function pluginAddress(input: string): string {
  const text = input.trim()
  let u: URL
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text) } catch { throw new Error('This is not a web address.') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http and https addresses can be added.')
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address.')
  if (/\.m?js$/i.test(u.pathname)) refuseCode(u.href)
  return u.href
}

/** Look at an address (one GET without cookies or login) and propose a catalog entry. */
export async function inspect(input: string, hasFeature: (id: string) => boolean): Promise<{ found: Found; note: string | null }> {
  if (looksLikeManifest(input)) return { found: fromManifest(input, null, hasFeature), note: null }
  const url = pluginAddress(input)
  const plain = () => linkDraft({ url, label: new URL(url).host.replace(/^www\./, '') })
  let res: Response
  try {
    res = responseFromPayload(await backend.proxyFetch(url, 'GET', 'text/turtle, text/html;q=0.9'))
  } catch (e) {
    return { found: plain(), note: `The address did not answer (${String((e as Error)?.message ?? e).slice(0, 160)}). You can add it anyway.` }
  }
  if (!res.ok) return { found: plain(), note: `The address answered with an error (${res.status}). You can add it anyway.` }
  const type = res.headers.get('content-type') ?? ''
  const text = await res.text()
  if (/turtle|\bn3\b/.test(type) || (/\.ttl$/i.test(new URL(url).pathname) && !/html/.test(type))) return { found: fromManifest(text, url, hasFeature), note: null }
  if (/javascript/.test(type)) refuseCode(url)
  return { found: /html/.test(type) ? readPage(text, url) : plain(), note: null }
}
