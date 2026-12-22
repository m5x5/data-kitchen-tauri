/** SPARQL query page: pure logic (addresses, query text, results, table text, CSV). */
import { PREFIXES } from '../../core/prefixes'

/** Prefixes the original added to every query (its solid-namespace list) that are not in PREFIXES. */
const EXTRA: Record<string, string> = {
  contact: 'http://www.w3.org/2000/10/swap/pim/contact#',
  link: 'http://www.w3.org/2007/ont/link#',
  media: 'http://www.iana.org/assignments/media-types/',
  mo: 'http://purl.org/ontology/mo/',
  rss: 'http://purl.org/rss/1.0/',
  sched: 'http://www.w3.org/ns/pim/schedule#',
  stat: 'http://www.w3.org/ns/posix/stat#',
  trip: 'http://www.w3.org/ns/pim/trip#',
}
export const QUERY_PREFIXES: Record<string, string> = { ...EXTRA, ...PREFIXES }

export const ALL_TRIPLES = 'SELECT ?subject ?predicate ?object WHERE { ?subject ?predicate ?object. }'
export const ENDPOINT_LIMIT = 1000
export const PAGE_SIZE = 100

// ---------- page address ----------
export function queryUri(source = '', query = ''): string {
  const p = new URLSearchParams()
  if (source) p.set('source', source)
  if (query) p.set('query', query)
  const s = p.toString()
  return 'kitchen:query' + (s ? '?' + s : '')
}
export function parseQueryUri(uri: string): { source: string; query: string } {
  const p = new URLSearchParams(uri.split('?').slice(1).join('?'))
  return { source: p.get('source') ?? '', query: p.get('query') ?? '' }
}

// ---------- query text ----------
/** Remove comments and blank out strings and IRIs, so keywords and prefixes can be found safely. */
export function skeleton(q: string): string {
  return q.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|<[^<>"{}|^`\\\s]*>|#[^\n]*/g, (m) => (m[0] === '#' ? ' ' : m[0] === '<' ? '<>' : '""'))
}

export type QueryForm = 'SELECT' | 'ASK' | 'CONSTRUCT' | 'DESCRIBE' | 'UPDATE' | 'UNKNOWN'
export function queryForm(q: string): QueryForm {
  let s = skeleton(q)
  for (;;) {
    const m = /^\s*(PREFIX\s+[^\s:]*:\s*<>|BASE\s*<>)/i.exec(s)
    if (!m) break
    s = s.slice(m[0].length)
  }
  const kw = /^\s*([a-z]+)/i.exec(s)?.[1]?.toUpperCase() ?? ''
  if (kw === 'SELECT' || kw === 'ASK' || kw === 'CONSTRUCT' || kw === 'DESCRIBE') return kw
  if (['INSERT', 'DELETE', 'LOAD', 'CLEAR', 'CREATE', 'DROP', 'COPY', 'MOVE', 'ADD', 'WITH'].includes(kw)) return 'UPDATE'
  return 'UNKNOWN'
}

/**
 * Declare the well-known prefixes a query uses without declaring them, and ":" as the source's own
 * namespace, like the original. Only what is used is added, so endpoints see a readable query.
 */
export function withPrefixes(q: string, source: string): string {
  const s = skeleton(q)
  const declared = new Set([...s.matchAll(/\bPREFIX\s+([^\s:]*):/gi)].map((m) => m[1]))
  const used = new Set([...s.replace(/\bPREFIX\s+[^\s:]*:\s*<>/gi, ' ').matchAll(/(?:^|[\s({|/^!,;.[*+?])([A-Za-z][\w-]*)?:(?=[\w%\\-]|[\s;,.)}]|$)/g)].map((m) => m[1] ?? ''))
  const lines: string[] = []
  for (const p of [...used].sort()) {
    if (declared.has(p)) continue
    const ns = p === '' ? source.replace(/#.*$/, '') + '#' : QUERY_PREFIXES[p]
    if (ns) lines.push(`PREFIX ${p}: <${ns}>`)
  }
  return lines.length ? lines.join('\n') + '\n' + q : q
}

// ---------- what is it? ----------
export type SourceKind = 'document' | 'endpoint'
const RDF_EXT = /\.(ttl|n3|nt|nq|trig|jsonld|rdf|owl|acl|meta)$/i

/** What an address looks like, or null if only a request can tell. */
export function guessKind(uri: string): SourceKind | null {
  let u: URL
  try { u = new URL(uri) } catch { return null }
  if (u.pathname.length > 1 && u.pathname.endsWith('/') && !/sparql\/$/i.test(u.pathname)) return 'document'
  if (RDF_EXT.test(u.pathname)) return 'document'
  if (/(^|\/)(sparql|query)\/?$/i.test(u.pathname) || /^(query|sparql)\./i.test(u.hostname)) return 'endpoint'
  return null
}

const FORMATS: Record<string, string> = {
  'text/turtle': 'text/turtle', 'application/x-turtle': 'text/turtle',
  'text/n3': 'text/n3', 'text/rdf+n3': 'text/n3',
  'application/n-triples': 'application/n-triples', 'application/n-quads': 'application/n-quads', 'application/trig': 'application/trig',
  'application/ld+json': 'application/ld+json', 'application/rdf+xml': 'application/rdf+xml',
}
const BY_EXT: Record<string, string> = {
  ttl: 'text/turtle', acl: 'text/turtle', meta: 'text/turtle', n3: 'text/n3', nt: 'application/n-triples', nq: 'application/n-quads',
  trig: 'application/trig', jsonld: 'application/ld+json', rdf: 'application/rdf+xml', owl: 'application/rdf+xml',
}
/** The RDF format of a response; the extension only decides for untyped files. */
export function rdfFormat(contentType: string | null, uri: string): string | null {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase()
  if (FORMATS[mime]) return FORMATS[mime]
  if (mime && mime !== 'text/plain' && mime !== 'application/octet-stream' && mime !== 'application/xml' && mime !== 'text/xml') return null
  const ext = /\.([a-z0-9]+)$/i.exec(uri.replace(/[?#].*$/, ''))?.[1]?.toLowerCase() ?? ''
  return BY_EXT[ext] ?? null
}

// ---------- results ----------
export interface Term { type: 'uri' | 'bnode' | 'literal' | 'triple'; value: string; lang?: string; datatype?: string }
export type Row = Record<string, Term | undefined>
export type Results = { kind: 'table'; vars: string[]; rows: Row[] } | { kind: 'boolean'; value: boolean }

function term(t: any): Term | undefined {
  if (!t || typeof t !== 'object') return undefined
  if (t.type === 'triple' && t.value && typeof t.value === 'object') {
    const parts = ['subject', 'predicate', 'object'].map((k) => { const x = term(t.value[k]); return x ? toNt(x) : '?' })
    return { type: 'triple', value: `<<( ${parts.join(' ')} )>>` }
  }
  if (typeof t.value !== 'string') return undefined
  const type = t.type === 'uri' || t.type === 'bnode' ? t.type : 'literal'
  return { type, value: t.value, ...(t['xml:lang'] ? { lang: String(t['xml:lang']) } : {}), ...(t.datatype ? { datatype: String(t.datatype) } : {}) }
}
function toNt(t: Term): string {
  if (t.type === 'uri') return `<${t.value}>`
  if (t.type === 'bnode') return `_:${t.value}`
  return t.type === 'triple' ? t.value : JSON.stringify(t.value) + (t.lang ? `@${t.lang}` : t.datatype ? `^^<${t.datatype}>` : '')
}

/** SPARQL 1.1/1.2 Query Results JSON. */
export function parseResultsJson(text: string): Results {
  let j: any
  try { j = JSON.parse(text) } catch { throw new Error('The answer is not valid SPARQL results JSON.') }
  if (typeof j?.boolean === 'boolean') return { kind: 'boolean', value: j.boolean }
  if (!Array.isArray(j?.results?.bindings)) throw new Error('The answer is not SPARQL results JSON.')
  const vars: string[] = Array.isArray(j.head?.vars) ? j.head.vars.map(String) : []
  const rows: Row[] = j.results.bindings.map((b: any) => Object.fromEntries(vars.map((v) => [v, Object.hasOwn(b, v) ? term(b[v]) : undefined])))
  return { kind: 'table', vars, rows }
}

// ---------- display ----------
const NAMESPACES = Object.entries(QUERY_PREFIXES).sort((a, b) => b[1].length - a[1].length)
export interface ShortenOptions { source?: string; localBase?: string | null; remoteBase?: string | null }
/** Short form of an IRI: ":x" in the queried document, "./x" local pod, "/x" remote pod, "foaf:name". */
export function shorten(iri: string, o: ShortenOptions = {}): string {
  const doc = o.source?.replace(/#.*$/, '')
  if (doc && iri === doc) return '<>'
  if (doc && iri.startsWith(doc + '#')) return ':' + iri.slice(doc.length + 1)
  if (o.localBase && iri.startsWith(o.localBase)) return './' + iri.slice(o.localBase.length)
  if (o.remoteBase && iri.startsWith(o.remoteBase)) return '/' + iri.slice(o.remoteBase.length)
  if (iri.startsWith('http://www.w3.org/ns/iana/media-types/')) return iri.slice(38).replace(/#Resource$/, '')
  if (iri.startsWith('http://www.iana.org/assignments/link-relations/')) return 'link:' + iri.slice(47)
  for (const [p, ns] of NAMESPACES) if (iri.startsWith(ns) && iri.length > ns.length && !/[/#]/.test(iri.slice(ns.length))) return `${p}:${iri.slice(ns.length)}`
  return iri.replace(/^https?:\/\//, '')
}
const XSD = 'http://www.w3.org/2001/XMLSchema#'
export function literalNote(t: Term): string {
  if (t.lang) return '@' + t.lang
  if (!t.datatype || t.datatype === XSD + 'string') return ''
  return shorten(t.datatype)
}
/** Only web addresses become links: results are untrusted and may contain javascript: and the like. */
export const isLink = (t: Term): boolean => t.type === 'uri' && /^https?:\/\//i.test(t.value)

export function pageOf<T>(rows: T[], page: number, size = PAGE_SIZE): { rows: T[]; page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const p = Math.min(Math.max(0, page), pages - 1)
  return { rows: rows.slice(p * size, (p + 1) * size), page: p, pages, from: rows.length ? p * size + 1 : 0, to: Math.min(rows.length, (p + 1) * size) }
}

// ---------- CSV (SPARQL 1.1 Query Results CSV) ----------
const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
export function toCsv(r: Extract<Results, { kind: 'table' }>): string {
  const line = (cells: string[]) => cells.map(cell).join(',') + '\r\n'
  return line(r.vars) + r.rows.map((row) => line(r.vars.map((v) => { const t = row[v]; return !t ? '' : t.type === 'bnode' ? `_:${t.value}` : t.value }))).join('')
}

/** A readable reason from an endpoint's error page. */
export function errorText(body: string): string {
  const t = body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  // Stack traces (Blazegraph, Jena) add nothing for the reader.
  const s = t.split(/\n\s*at [\w.$]+\(/)[0].replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  return s.length > 600 ? s.slice(0, 600) + '…' : s
}
