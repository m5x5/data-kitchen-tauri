/** Fetches documents and folders with the user's session, or asks a SPARQL endpoint. */
import { errorText, guessKind, parseResultsJson, queryForm, rdfFormat, withPrefixes, type Results, type SourceKind } from './engine'
import type { LoadedDoc, WorkerReply, WorkerRequest } from './worker'

export const RDF_ACCEPT = 'text/turtle, application/ld+json;q=0.9, application/n-triples;q=0.9, application/rdf+xml;q=0.8, */*;q=0.1'
export const MAX_FILES = 200
const MAX_BYTES = 64 * 1024 * 1024
const TIMEOUT_MS = 65_000

export interface Deps {
  /** The user's session, with the app's CORS fallback. */
  session: (url: string, init?: RequestInit) => Promise<Response>
  /** No cookies, no login. */
  plain: (url: string, init?: RequestInit) => Promise<Response>
  /** Credential-free GET through the app for servers without CORS; null if switched off. */
  proxy: ((url: string, accept: string) => Promise<Response>) | null
  /** May this address be sent the login token (the user's own pods)? */
  mayUseLogin: (url: string) => boolean
  /** JSON-LD with a remote @context, which the query engine does not load itself. */
  toNTriples: (text: string, uri: string, format: string) => Promise<string>
  runWorker: (req: WorkerRequest, signal: AbortSignal) => Promise<WorkerReply>
}
export interface QueryInput { source: string; query: string; kind: SourceKind | 'auto'; includeFiles: boolean }
export interface QueryOutcome { results: Results; kind: SourceKind; warnings: string[]; triples?: number; sent: string }

export class QueryError extends Error {}

export async function readText(res: Response, max = MAX_BYTES): Promise<string> {
  if (!res.body) return res.text()
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let out = ''
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out + dec.decode()
    n += value.length
    if (n > max) { reader.cancel().catch(() => {}); throw new QueryError(`The answer is larger than ${max / 1024 / 1024} MB. Add a LIMIT to the query.`) }
    out += dec.decode(value, { stream: true })
  }
}

function httpProblem(status: number, uri: string): string {
  if (status === 401) return `${uri} is private. Log in to query it.`
  if (status === 403) return `Your WebID has no access to ${uri}.`
  if (status === 404) return `There is nothing at ${uri} (404).`
  return `${uri} answered with status ${status}.`
}

async function loadDoc(uri: string, d: Deps, signal: AbortSignal): Promise<LoadedDoc> {
  let res: Response
  try {
    res = await d.session(uri, { headers: { Accept: RDF_ACCEPT }, signal })
  } catch (e) {
    if (signal.aborted) throw e
    throw new QueryError(`${uri} could not be reached.`)
  }
  if (!res.ok) throw new QueryError(httpProblem(res.status, uri))
  const format = rdfFormat(res.headers.get('content-type'), uri)
  if (!format) throw new QueryError(`${uri} is not RDF (${res.headers.get('content-type')?.split(';')[0] || 'unknown type'}).`)
  return { uri, format, text: await readText(res) }
}

const MEMBERS = 'SELECT ?m ?t WHERE { <> <http://www.w3.org/ns/ldp#contains> ?m OPTIONAL { ?m a ?t } }'

async function loadFolderFiles(folder: LoadedDoc, d: Deps, signal: AbortSignal, warnings: string[]): Promise<LoadedDoc[]> {
  const r = await d.runWorker({ docs: [folder], query: MEMBERS, base: folder.uri, form: 'SELECT' }, signal)
  if (!r.ok) throw new QueryError(`The folder listing could not be read: ${r.error}`)
  const t = parseResultsJson(r.json)
  const all = t.kind === 'table' ? [...new Set(t.rows.map((x) => x.m?.value ?? ''))].filter((u) => /^https?:/.test(u) && !u.endsWith('/')) : []
  // Images, films and the like are not worth downloading to find out they are not RDF.
  const files = all.filter((u) => !/\.(jpe?g|png|gif|webp|avif|svg|ico|mp[34]|m4[av]|webm|mov|wav|flac|ogg|pdf|zip|gz|dmg|docx?|xlsx?|pptx?|js|css|woff2?)$/i.test(u))
  if (files.length > MAX_FILES) warnings.push(`Only the first ${MAX_FILES} of ${files.length} files were queried.`)
  const todo = files.slice(0, MAX_FILES)
  const docs: LoadedDoc[] = []
  const skipped: string[] = []
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let u = todo.shift(); u; u = todo.shift()) {
      try { docs.push(await loadDoc(u, d, signal)) } catch (e) {
        if (signal.aborted) throw e
        skipped.push((e as Error).message)
      }
    }
  }))
  if (skipped.length) warnings.push(`${skipped.length} file${skipped.length > 1 ? 's were' : ' was'} left out: ${skipped.slice(0, 3).join(' ')}${skipped.length > 3 ? ' …' : ''}`)
  return docs.sort((a, b) => a.uri.localeCompare(b.uri))
}

async function queryDocuments(input: QueryInput, first: LoadedDoc | null, d: Deps, signal: AbortSignal): Promise<QueryOutcome> {
  const warnings: string[] = []
  const uri = input.source.replace(/#.*$/, '')
  const doc = first ?? (await loadDoc(uri, d, signal))
  const docs = [doc]
  if (uri.endsWith('/') && input.includeFiles) docs.push(...(await loadFolderFiles(doc, d, signal, warnings)))
  const form = queryForm(input.query) as WorkerRequest['form']
  const sent = withPrefixes(input.query, uri)
  let r = await d.runWorker({ docs, query: sent, base: uri, form }, signal)
  const converted = new Set<string>()
  while (!r.ok && r.doc) {
    const bad = docs.find((x) => x.uri === (r as { doc?: string }).doc)
    if (!bad) break
    if (bad.format === 'application/ld+json' && !converted.has(bad.uri)) {
      converted.add(bad.uri)
      try {
        bad.text = await d.toNTriples(bad.text, bad.uri, bad.format)
        bad.format = 'application/n-triples'
      } catch { /* reported below with the engine's message */ }
      if (bad.format !== 'application/ld+json') { r = await d.runWorker({ docs, query: sent, base: uri, form }, signal); continue }
    }
    if (docs.length === 1 || bad === doc) throw new QueryError(`${bad.uri} could not be read as ${bad.format}: ${r.error}`)
    warnings.push(`${bad.uri} was left out: ${r.error}`)
    docs.splice(docs.indexOf(bad), 1)
    r = await d.runWorker({ docs, query: sent, base: uri, form }, signal)
  }
  if (!r.ok) throw new QueryError(`The query could not be run: ${r.error}`)
  return { results: parseResultsJson(r.json), kind: 'document', warnings, triples: r.triples, sent }
}

async function queryEndpoint(input: QueryInput, d: Deps, signal: AbortSignal): Promise<QueryOutcome> {
  const form = queryForm(input.query)
  const triples = form === 'CONSTRUCT' || form === 'DESCRIBE'
  // Safelisted headers and form encoding only: no CORS preflight, which many endpoints refuse.
  const accept = triples ? 'application/n-triples, text/turtle;q=0.9' : 'application/sparql-results+json, application/json;q=0.5'
  const sent = withPrefixes(input.query, input.source)
  const u = new URL(input.source)
  u.hash = ''
  const get = new URL(u)
  get.searchParams.set('query', sent)
  const byGet = get.href.length < 4000
  const url = byGet ? get.href : u.href
  const init: RequestInit = byGet ? { headers: { Accept: accept }, signal } : { method: 'POST', body: new URLSearchParams({ query: sent }), headers: { Accept: accept }, signal }
  const own = d.mayUseLogin(u.href)
  let res: Response
  try {
    res = await (own ? d.session(url, init) : d.plain(url, { ...init, credentials: 'omit' }))
  } catch (e) {
    if (signal.aborted) throw e
    if (!d.proxy || !byGet || own) throw new QueryError(`The endpoint ${u.href} could not be reached.${byGet ? '' : ' Long queries only work on endpoints that allow requests from other sites (CORS).'}`)
    try { res = await d.proxy(url, accept) } catch (e2) {
      if (signal.aborted) throw e2
      throw new QueryError(`The endpoint ${u.href} could not be reached: ${String((e2 as Error)?.message ?? e2)}`)
    }
  }
  const text = await readText(res)
  if (!res.ok) {
    const why = errorText(text)
    if (res.status === 401 || res.status === 403) throw new QueryError(`The endpoint wants a login (${res.status}). Data Kitchen does not send your login to other people's endpoints.`)
    if (res.status === 429) throw new QueryError('The endpoint is limiting requests (429). Wait a minute and try again.')
    throw new QueryError(`The endpoint answered with status ${res.status}${why ? `: ${why}` : '.'}`)
  }
  if (triples) {
    const format = rdfFormat(res.headers.get('content-type'), '') ?? 'text/turtle'
    const r = await d.runWorker({ docs: [{ uri: u.href, format, text }], query: 'SELECT ?subject ?predicate ?object WHERE { ?subject ?predicate ?object }', base: u.href, form: 'SELECT' }, signal)
    if (!r.ok) throw new QueryError(`The endpoint's answer could not be read: ${r.error}`)
    return { results: parseResultsJson(r.json), kind: 'endpoint', warnings: [], sent }
  }
  const type = res.headers.get('content-type')?.split(';')[0] ?? ''
  if (/html/i.test(type)) throw new QueryError(`${u.href} answered with a web page, not with query results. Is it a SPARQL endpoint?`)
  return { results: parseResultsJson(text), kind: 'endpoint', warnings: [], sent }
}

export async function runQuery(input: QueryInput, d: Deps, outer: AbortSignal): Promise<QueryOutcome> {
  const form = queryForm(input.query)
  if (form === 'UPDATE') throw new QueryError('This page only reads data. INSERT, DELETE and other updates are not run.')
  if (form === 'UNKNOWN') throw new QueryError('A query starts with SELECT, ASK, CONSTRUCT or DESCRIBE.')
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS)
  const signal = AbortSignal.any([outer, timeout.signal])
  try {
    let kind = input.kind === 'auto' ? guessKind(input.source) : input.kind
    let first: LoadedDoc | null = null
    if (!kind) {
      // Ask the address itself: RDF that does not describe a SPARQL service is a document.
      try {
        first = await loadDoc(input.source.replace(/#.*$/, ''), d, signal)
        kind = /sparql-service-description#/.test(first.text) ? 'endpoint' : 'document'
      } catch (e) {
        if (signal.aborted) throw e
        if (/private|no access|nothing at|could not be reached/.test((e as Error).message)) throw e
        kind = 'endpoint'
      }
    }
    return kind === 'endpoint' ? await queryEndpoint(input, d, signal) : await queryDocuments(input, first, d, signal)
  } catch (e) {
    if (timeout.signal.aborted && !outer.aborted) throw new QueryError(`No answer after ${Math.round(TIMEOUT_MS / 1000)} seconds. Try a smaller query, for example with a LIMIT.`)
    throw e
  } finally {
    clearTimeout(timer)
  }
}
