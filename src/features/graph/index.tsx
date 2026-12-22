/** Live graph page: a document's source next to its picture (RDF graph, formatted Markdown, Mermaid diagram). */
import { useEffect, useRef, useState } from 'preact/hooks'
import { lazy, Suspense } from 'preact/compat'
import { FolderOpen, Save, Workflow } from 'lucide-preact'
import { backend } from '../../backend'
import { expandUri } from '../../core/uri'
import { mash, routedFetch } from '../../solid'
import { store, useStore } from '../../store'
import { tabs } from '../../tabs'
import { Button, ErrorText, Input, Muted, Segmented, Spinner } from '../../ui/kit'
import { explain } from '../editors/sync'
import { defineFeature, type PageProps } from '../types'
import { buildGraph, detectFormat, FORMATS, isRdf, type Format, type Graph, type StatementLike } from './model'
import { graphUri, parseGraphUri } from './open'

const ForceGraph = lazy(() => import('./ForceGraph').then((m) => ({ default: m.ForceGraph })))
const MAX_BYTES = 5 * 1024 * 1024
type View = 'split' | 'source' | 'picture'

function parseRdf(text: string, base: string, format: Format): Promise<StatementLike[]> {
  const $rdf = mash.$rdf
  const g = $rdf.graph()
  const mime = FORMATS.find((f) => f.value === format)!.mime
  return new Promise((resolve, reject) => {
    try {
      $rdf.parse(text, g, base || 'https://example.org/untitled', mime, (err: unknown) => (err ? reject(err) : resolve(g.statements)))
    } catch (e) { reject(e) }
  })
}

/** Sanitised output in a shadow root: its styles stay inside, and links open in the app. */
function Preview({ content, base }: { content: { el: Element; cls: string }; base: string }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    const blobs: string[] = []
    const h = host.current!
    const root = h.shadowRoot ?? h.attachShadow({ mode: 'open' })
    import('./render').then(({ PREVIEW_CSS }) => {
      if (!alive) return
      const style = document.createElement('style')
      style.textContent = PREVIEW_CSS
      const wrap = document.createElement('div')
      wrap.className = content.cls
      wrap.append(...(content.cls === 'md' ? [...content.el.childNodes] : [content.el]))
      // Images next to a private document need the login too.
      let origin = ''
      try { origin = new URL(base).origin } catch { /* no address */ }
      for (const img of wrap.querySelectorAll('img')) {
        const src = img.getAttribute('src') ?? ''
        if (!origin || !src.startsWith(origin + '/') || !store.auth.webId) continue
        img.removeAttribute('src')
        routedFetch()(src).then(async (r) => {
          if (!alive || !r.ok || !/^image\//.test(r.headers.get('content-type') ?? '')) return
          blobs.push(URL.createObjectURL(await r.blob()))
          img.src = blobs.at(-1)!
        }).catch(() => { /* alt text stays */ })
      }
      root.replaceChildren(style, wrap)
    })
    const click = (e: Event) => {
      const a = (e.composedPath() as Element[]).find((n) => n.tagName?.toLowerCase() === 'a') as Element | undefined
      const href = a?.getAttribute('href')
      if (!a) return
      e.preventDefault()
      e.stopPropagation()
      if (!href) return
      if (href.startsWith('#')) return void root.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView()
      if (href.startsWith('mailto:')) return void backend.openExternal(href)
      tabs.open(href, { background: (e as MouseEvent).metaKey })
    }
    root.addEventListener('click', click)
    return () => { alive = false; root.removeEventListener('click', click); blobs.forEach((b) => URL.revokeObjectURL(b)) }
  }, [content, base])
  return <div ref={host} class="dk-preview h-full overflow-auto" />
}

function GraphPage({ tab }: PageProps) {
  const uri = tab.history.current ?? 'kitchen:graph'
  return <LiveGraph key={uri} source={parseGraphUri(uri)} open={(u) => tabs.go(graphUri(u), tab)} />
}

type Picture = { graph: Graph } | { el: Element; cls: string } | null

function LiveGraph({ source, open }: { source: string; open: (uri: string) => void }) {
  useStore()
  const [address, setAddress] = useState(source)
  const [text, setText] = useState('')
  const [saved, setSaved] = useState<{ text: string; etag: string | null; type: string } | null>(null)
  const [format, setFormat] = useState<Format>('turtle')
  const [view, setView] = useState<View>('split')
  const [busy, setBusy] = useState(!!source)
  const [error, setError] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [picture, setPicture] = useState<Picture>(null)
  const [darkQuery] = useState(() => matchMedia('(prefers-color-scheme: dark)'))
  const [dark, setDark] = useState(darkQuery.matches)
  useEffect(() => { const f = () => setDark(darkQuery.matches); darkQuery.addEventListener('change', f); return () => darkQuery.removeEventListener('change', f) }, [])

  useEffect(() => {
    if (!source) return
    let alive = true
    ;(async () => {
      try {
        const r = await routedFetch()(source, { headers: { Accept: 'text/turtle, application/ld+json;q=0.9, text/markdown;q=0.9, application/rdf+xml;q=0.8, */*;q=0.5' }, cache: 'no-store' })
        if (!r.ok) throw new Error(explain(r.status, 'read'))
        const f = detectFormat(r.headers.get('content-type'), source)
        if (!f) throw new Error(`This page draws RDF, Markdown and Mermaid. The resource is ${r.headers.get('content-type')?.split(';')[0] || 'of unknown type'}.`)
        const t = await r.text()
        if (t.length > MAX_BYTES) throw new Error('The document is larger than 5 MB.')
        if (!alive) return
        setFormat(f); setText(t); setSaved({ text: t, etag: r.headers.get('etag'), type: r.headers.get('content-type') ?? FORMATS.find((x) => x.value === f)!.mime })
      } catch (e) { if (alive) setError((e as Error).message || 'The server could not be reached.') } finally { if (alive) setBusy(false) }
    })()
    return () => { alive = false }
  }, [source])

  // Redraw shortly after typing stops; a broken text keeps the last picture and says what is wrong.
  useEffect(() => {
    if (!text.trim()) { setPicture(null); setProblem(null); return }
    let alive = true
    const timer = setTimeout(async () => {
      try {
        let p: Picture
        if (isRdf(format)) p = { graph: buildGraph(await parseRdf(text, source, format), source) }
        else {
          const m = await import('./render')
          p = format === 'mermaid' ? { el: await m.mermaidSvg(text, dark), cls: 'diagram' } : { el: await m.markdownBody(text, source, dark), cls: 'md' }
        }
        if (alive) { setPicture(p); setProblem(null) }
      } catch (e) { if (alive) setProblem(String((e as Error)?.message ?? e).slice(0, 600)) }
    }, saved?.text === text ? 0 : 350)
    return () => { alive = false; clearTimeout(timer) }
  }, [text, format, dark])

  const folder = source.replace(/[?#].*$/, '').endsWith('/')
  const dirty = !!saved && saved.text !== text
  const save = async () => {
    if (!saved || !dirty) return
    if (!saved.etag) return setError('The server gives no version (ETag) for this document, so it is not overwritten from here.')
    setBusy(true); setError(null)
    const sent = text
    try {
      const r = await routedFetch()(source, { method: 'PUT', headers: { 'Content-Type': saved.type, 'If-Match': saved.etag }, body: sent })
      if (r.status === 412) throw new Error('The document changed on the server since you opened it, so it was not saved. Copy your text, then reload the page.')
      if (!r.ok) throw new Error(explain(r.status, 'write'))
      const etag = r.headers.get('etag') ?? (await routedFetch()(source, { method: 'HEAD', cache: 'no-store' })).headers.get('etag')
      setSaved({ ...saved, text: sent, etag })
      try { mash.kb.fetcher.unload(mash.$rdf.sym(source)) } catch { /* not loaded */ }
      store.toast('success', 'Saved')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const submit = (e: Event) => {
    e.preventDefault()
    const r = expandUri(address, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
    if (!r.ok) return setError(r.error)
    if (!/^https?:/.test(r.uri)) return setError('Enter the address of a document.')
    open(r.uri.replace(/#.*$/, ''))
  }
  const graph = picture && 'graph' in picture ? picture.graph : null
  return (
    <div class="dk-live-graph absolute inset-0 flex flex-col bg-bg text-base">
      <div class="flex flex-wrap items-center gap-2 border-b border-border bg-chrome-2 px-3 py-2">
        <form class="flex min-w-60 flex-1 gap-1.5" onSubmit={submit}>
          <Input mono class="flex-1" id="dk-graph-source" aria-label="Document" placeholder="Address of a Turtle, JSON-LD, Markdown or Mermaid document" value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} />
          <Button type="submit"><FolderOpen size={14} />Open</Button>
        </form>
        {!source && <Segmented<Format> value={format} onChange={(f) => { setFormat(f); setPicture(null) }} options={FORMATS.filter((f) => f.value !== 'rdfxml').map(({ value, label }) => ({ value, label }))} />}
        <Segmented<View> value={view} onChange={setView} options={[{ value: 'source', label: 'Source' }, { value: 'split', label: 'Both' }, { value: 'picture', label: 'Picture' }]} />
        {source && !folder && <Button id="dk-graph-save" variant="primary" disabled={!dirty || busy} onClick={save}><Save size={14} />Save</Button>}
        {busy && <Spinner />}
      </div>
      {error && <div class="border-b border-border px-4 py-2"><ErrorText>{error}</ErrorText></div>}
      <div class="flex min-h-0 flex-1">
        {view !== 'picture' && (
          <textarea id="dk-graph-text" aria-label="Source text" spellcheck={false} readOnly={folder} class={`h-full resize-none bg-input p-3 font-mono text-[12px]/[1.5] outline-none ${view === 'split' ? 'w-2/5 border-r border-border' : 'w-full'}`}
            placeholder={source ? '' : 'Type or paste a document; the picture follows.'} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => { if (e.metaKey && e.key === 's') { e.preventDefault(); save() } }} />
        )}
        {view !== 'source' && (
          <div class="relative h-full min-w-0 flex-1">
            <Suspense fallback={<div class="p-6"><Spinner /></div>}>
              {graph ? (graph.nodes.length ? <ForceGraph graph={graph} /> : <div class="p-6"><Muted>This document contains no triples.</Muted></div>)
                : picture && 'el' in picture ? <Preview content={picture} base={source} />
                  : !busy && !error && !problem && <div class="grid h-full place-items-center p-6 text-center"><Muted>{source ? 'This document is empty.' : 'The picture appears here.'}</Muted></div>}
            </Suspense>
            {graph && graph.total > graph.nodes.length && <p class="absolute top-3 left-3 rounded-md border border-border bg-bg px-2.5 py-1 text-sm">Showing the {graph.nodes.length} best connected of {graph.total.toLocaleString('en')} resources</p>}
            {problem && <div id="dk-graph-problem" class="absolute inset-x-3 bottom-14 rounded-lg border border-border bg-bg px-3 py-2 shadow-pop"><ErrorText><span class="whitespace-pre-wrap">{problem}</span></ErrorText></div>}
          </div>
        )}
      </div>
    </div>
  )
}

export default defineFeature({ id: 'graph', title: 'Live graph', icon: Workflow, page: GraphPage, order: 25 })
