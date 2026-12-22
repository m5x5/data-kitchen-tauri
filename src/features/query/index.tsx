import { useEffect, useRef, useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight, Download, ListTree, Play, RotateCcw, Square, TableProperties } from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { responseFromPayload } from '../../core/fetchRouter'
import { expandUri } from '../../core/uri'
import { mash, routedFetch } from '../../solid'
import { store, useStore } from '../../store'
import { tabs } from '../../tabs'
import { Banner, Button, ErrorText, Field, IconButton, Input, LinkButton, Muted, Page, PageTitle, Segmented, Spinner, Switch, Textarea } from '../../ui/kit'
import { go } from '../shared'
import { defineFeature, type PageProps } from '../types'
import { ALL_TRIPLES, ENDPOINT_LIMIT, guessKind, isLink, literalNote, pageOf, parseQueryUri, shorten, toCsv, type Term } from './engine'
import { runQuery, type Deps, type QueryInput, type QueryOutcome } from './run'
import type { WorkerReply, WorkerRequest } from './worker'

const val = (e: Event) => (e.target as HTMLInputElement).value

function runWorker(req: WorkerRequest, signal: AbortSignal): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const end = (f: () => void) => { w.terminate(); signal.removeEventListener('abort', stop); f() }
    const stop = () => end(() => reject(new DOMException('Cancelled', 'AbortError')))
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop)
    w.onmessage = (e: MessageEvent<WorkerReply>) => end(() => resolve(e.data))
    w.onerror = (e) => end(() => reject(new Error(`The query engine failed: ${e.message || 'it could not be loaded'}`)))
    w.postMessage(req)
  })
}

function toNTriples(text: string, uri: string, format: string): Promise<string> {
  const $rdf = mash.$rdf
  const g = $rdf.graph()
  return new Promise((resolve, reject) => {
    $rdf.parse(text, g, uri, format, (err: unknown) => {
      if (err) return reject(err)
      resolve($rdf.serialize(null, g, uri, 'application/n-triples') ?? '')
    })
  })
}

const origin = (u: string | null | undefined) => { try { return u ? new URL(u).origin : '' } catch { return '' } }

const deps = (): Deps => ({
  session: routedFetch(),
  plain: (u, i) => window.fetch(u, i),
  proxy: inTauri && store.config.corsFallback ? async (u, accept) => responseFromPayload(await backend.proxyFetch(u, 'GET', accept)) : null,
  mayUseLogin: (u) => !!store.auth.webId && [store.auth.webId, store.pod?.baseUrl].some((x) => origin(x) && origin(x) === origin(u)),
  toNTriples,
  runWorker,
})

/** The form and its last answer per tab, so Back from a clicked result shows the table again. */
interface Kept { uri: string; input: QueryInput; outcome: QueryOutcome | null; page: number }
const kept = new WeakMap<object, Kept>()

function Cell({ t, source }: { t: Term | undefined; source: string }) {
  if (!t) return null
  const short = t.type === 'uri' ? shorten(t.value, { source, localBase: store.localBase, remoteBase: store.config.remoteBase }) : t.type === 'bnode' ? '_:' + t.value.slice(0, 8) : t.value
  if (isLink(t)) return <LinkButton data-uri={t.value} title={t.value} onClick={go(t.value)}>{short}</LinkButton>
  const note = t.type === 'literal' ? literalNote(t) : ''
  return <span title={t.value.slice(0, 1000)} class="[overflow-wrap:anywhere]">{short.length > 500 ? short.slice(0, 500) + '…' : short}{note && <span class="ml-1.5 text-xs text-muted">{note}</span>}</span>
}

function QueryPage({ tab }: PageProps) {
  const uri = tab.history.current ?? 'kitchen:query'
  return <QueryForm key={uri} tab={tab} uri={uri} />
}

function QueryForm({ tab, uri }: PageProps & { uri: string }) {
  useStore()
  const before = kept.get(tab)?.uri === uri ? kept.get(tab)! : null
  const initial = parseQueryUri(uri)
  const [input, setInput] = useState<QueryInput>(before?.input ?? { source: initial.source, query: initial.query, kind: 'auto', includeFiles: false })
  const [outcome, setOutcome] = useState<QueryOutcome | null>(before?.outcome ?? null)
  const [page, setPage] = useState(before?.page ?? 0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const set = (p: Partial<QueryInput>) => setInput((i) => ({ ...i, ...p }))
  useEffect(() => { kept.set(tab, { uri: tab.history.current ?? uri, input, outcome, page }) }, [input, outcome, page])
  useEffect(() => () => abort.current?.abort(), [])

  const run = async (all = false) => {
    setError(null)
    const r = expandUri(input.source, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
    if (!r.ok) return setError(input.source.trim() ? r.error : 'Enter the address of an RDF document, a folder or a SPARQL endpoint.')
    if (r.uri.startsWith('kitchen:')) return setError('Pages of the app cannot be queried.')
    const kind = input.kind === 'auto' ? guessKind(r.uri) : input.kind
    const query = all ? ALL_TRIPLES + (kind === 'endpoint' ? ` LIMIT ${ENDPOINT_LIMIT}` : '') : input.query
    if (!query.trim()) return setError('Enter a query, or choose “All triples”.')
    const next = { ...input, source: r.uri, query }
    setInput(next)
    abort.current?.abort()
    const ac = (abort.current = new AbortController())
    setBusy(true)
    setOutcome(null)
    setPage(0)
    try {
      const o = await runQuery(next, deps(), ac.signal)
      if (abort.current === ac) setOutcome(o)
    } catch (e) {
      if (abort.current === ac) setError(ac.signal.aborted ? 'Cancelled.' : (e as Error)?.message ?? String(e))
    } finally {
      if (abort.current === ac) setBusy(false)
    }
  }
  const reset = () => {
    abort.current?.abort()
    abort.current = null
    setBusy(false); setError(null); setOutcome(null); setPage(0)
    setInput({ source: '', query: '', kind: 'auto', includeFiles: false })
  }
  const table = outcome?.results.kind === 'table' ? outcome.results : null
  const p = table ? pageOf(table.rows, page) : null
  const exportCsv = async () => {
    try {
      const path = await backend.invoke<string | null>('save_text', { name: 'query-results.csv', text: toCsv(table!) })
      if (path) store.toast('success', `Saved ${path}`)
    } catch (e) { store.toast('error', String(e)) }
  }
  const folder = /\/$/.test(input.source.trim()) && input.kind !== 'endpoint'
  return (
    <Page class="max-w-300">
      <PageTitle>SPARQL query</PageTitle>
      <form class="dk-query" onSubmit={(e) => { e.preventDefault(); run() }}>
        <Field label="Endpoint, document or folder">
          <Input mono id="dk-query-source" value={input.source} placeholder="https://query.wikidata.org/sparql, ./public/test.ttl or /profile/card" onInput={(e) => set({ source: val(e) })} />
        </Field>
        <div class="flex flex-wrap items-center gap-4">
          <Segmented value={input.kind} onChange={(kind) => set({ kind })} options={[{ value: 'auto', label: 'Detect' }, { value: 'document', label: 'Document or folder' }, { value: 'endpoint', label: 'SPARQL endpoint' }]} />
          {folder && <Switch id="dk-query-files" label="Also query the RDF files in this folder" checked={input.includeFiles} onChange={(includeFiles) => set({ includeFiles })} />}
        </div>
        <Field label="Query" hint="Well-known prefixes such as foaf: and ldp: are added for you; “:” is the document itself. ⌘↩ runs the query.">
          <Textarea id="dk-query-text" rows={7} value={input.query} placeholder="SELECT ?name WHERE { ?person foaf:name ?name }" onInput={(e) => set({ query: val(e) })}
            onKeyDown={(e) => { if (e.metaKey && e.key === 'Enter') { e.preventDefault(); run() } }} />
        </Field>
        <div class="flex flex-wrap items-center gap-2">
          <Button id="dk-query-run" type="submit" variant="primary" disabled={busy}><Play size={14} />Run query</Button>
          <Button id="dk-query-all" disabled={busy} onClick={() => run(true)}><ListTree size={14} />All triples</Button>
          <Button id="dk-query-reset" variant="ghost" onClick={reset}><RotateCcw size={14} />Reset</Button>
          {busy && <span class="flex items-center gap-2 bg-transparent text-muted" role="status"><Spinner />Running… <Button size="sm" onClick={() => abort.current?.abort()}><Square size={12} />Cancel</Button></span>}
        </div>
      </form>

      <div id="dk-query-results" class="mt-5" aria-live="polite">
        {error && <ErrorText><span class="whitespace-pre-wrap">{error}</span></ErrorText>}
        {outcome?.warnings.map((w) => <Banner key={w} tone="warn" icon={null}>{w}</Banner>)}
        {outcome?.results.kind === 'boolean' && <p class="text-[16px]">Answer: <b class="font-semibold">{outcome.results.value ? 'yes' : 'no'}</b></p>}
        {table && !table.rows.length && <Muted>No results found{outcome!.triples !== undefined ? ` in ${outcome!.triples.toLocaleString('en')} triples` : ''}.</Muted>}
        {table && p && table.rows.length > 0 && (
          <>
            <div class="mb-2 flex flex-wrap items-center gap-2 text-base">
              <TableProperties size={15} class="text-muted" />
              <span id="dk-query-count" class="flex-1">{table.rows.length.toLocaleString('en')} result{table.rows.length === 1 ? '' : 's'}{outcome!.triples !== undefined ? ` from ${outcome!.triples.toLocaleString('en')} triples` : ''}</span>
              {p.pages > 1 && (
                <span class="flex items-center gap-1">
                  <IconButton size="icon-sm" label="Previous page" disabled={p.page === 0} onClick={() => setPage(p.page - 1)}><ChevronLeft size={15} /></IconButton>
                  <span class="tabular-nums">{p.from.toLocaleString('en')}–{p.to.toLocaleString('en')}</span>
                  <IconButton size="icon-sm" label="Next page" disabled={p.page === p.pages - 1} onClick={() => setPage(p.page + 1)}><ChevronRight size={15} /></IconButton>
                </span>
              )}
              <Button id="dk-query-csv" size="sm" onClick={exportCsv} disabled={!inTauri}><Download size={13} />Export CSV</Button>
            </div>
            <div class="overflow-x-auto rounded-lg border border-border">
              <table class="w-full text-left text-base">
                <thead class="bg-chrome"><tr>{table.vars.map((v) => <th key={v} scope="col" class="border-b border-border px-2.5 py-1.5 font-semibold">{v}</th>)}</tr></thead>
                <tbody>
                  {p.rows.map((row, i) => (
                    <tr key={i} class="border-b border-border last:border-b-0 hover:bg-hover">
                      {table.vars.map((v) => <td key={v} class="max-w-130 px-2.5 py-1.25 align-top"><Cell t={row[v]} source={outcome!.kind === 'document' ? input.source : ''} /></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Page>
  )
}

export default defineFeature({ id: 'query', title: 'SPARQL query', icon: TableProperties, page: QueryPage, menu: { accelerator: 'CmdOrCtrl+Shift+Y' }, order: 20 })
