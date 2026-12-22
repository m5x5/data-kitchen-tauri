/** SolidOS apps on the pod: open, create from the shipped templates, or point to another address. */
import { useEffect, useState } from 'preact/hooks'
import { Boxes, LogIn, TriangleAlert } from 'lucide-preact'
import { store, useStore } from '../../store'
import { routedFetch } from '../../solid'
import { openPage } from '../../ui/App'
import { Badge, Button, Code, ErrorText, IconButton, Input, Muted, Page, PageTitle, Section, Spinner } from '../../ui/kit'
import { X } from 'lucide-preact'
import type { PageProps } from '../types'
import { shippedEntries } from './files-catalog'
import { solidosIcon } from './icons'
import { docOf } from './rdf'
import { param, resolve, SOLIDOS_APPS } from './resolve'
import { solidosUri } from './run'
import { APPS, createApp, stateOf, type AppState, type SolidosApp } from './solidos'
import { plugins, usePlugins } from './state'

/** The catalog entry of an app (its "source" says which document it opens). */
function entryOf(app: SolidosApp): string | null {
  for (const e of shippedEntries().values()) { const t = resolve(e, () => false); if (t.do === 'solidos' && t.app === app) return e.iri }
  return null
}

export function SolidosPage({ tab }: PageProps) {
  usePlugins()
  const wanted = tab.history.current?.split('#')[1]
  return (
    <Page>
      <PageTitle><Boxes size={24} class="text-accent" />SolidOS apps</PageTitle>
      <Muted>Address book, chat, meetings, notes and tasks, shown by SolidOS. Each one is a document on a pod; by default on the pod in this app.</Muted>
      {SOLIDOS_APPS.map((a) => <AppCard key={a} app={a} wanted={a === wanted} />)}
    </Page>
  )
}

function AppCard({ app, wanted }: { app: SolidosApp; wanted: boolean }) {
  const s = useStore()
  const iri = entryOf(app)
  const m = plugins.model
  const source = iri && m?.has(iri) ? param(m.entry(iri), 'source') ?? '' : ''
  const doc = /^https?:/.test(source) ? source : `./solidos-apps/${app}/index.ttl#this`
  const uri = solidosUri(doc)
  const [state, setState] = useState<AppState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [other, setOther] = useState<string | null>(null)
  const custom = /^https?:/.test(source)
  const Icon = solidosIcon(app)

  useEffect(() => {
    if (!uri || s.auth.busy) return
    let on = true
    setState(null)
    void stateOf(uri, routedFetch()).then((x) => on && setState(x))
    return () => { on = false }
  }, [uri, s.auth.webId, s.auth.busy])
  useEffect(() => { if (wanted) document.getElementById('app-' + app)?.scrollIntoView({ block: 'nearest' }) }, [wanted])

  const create = async () => {
    setBusy(true)
    setError(null)
    try {
      await createApp(app, uri!, store.auth.webId!, routedFetch())
      setState('there')
      openPage(uri!)
    } catch (e) { setError(`Could not create it. ${(e as Error).message}`) }
    setBusy(false)
  }
  const point = (address: string | null) => {
    if (address && !/^https?:\/\/[^\s/]+\/\S+$/.test(address)) return setError('Enter the full address of the document, starting with https://')
    setError(null)
    const shippedSource = param(shippedEntries().get(iri!)!, 'source')!
    const r = plugins.edit(`Address of ${APPS[app].title}`, (x) => x.setParam(iri!, 'source', address ?? shippedSource))
    if (r.ok) setOther(null)
    else setError(r.error)
  }
  return (
    <Section title={APPS[app].title} icon={<Icon size={16} />} id={'app-' + app}>
      <div class={wanted ? 'rounded-lg ring-2 ring-accent ring-offset-8 ring-offset-chrome-2' : undefined}>
        <Muted>{APPS[app].what}. {uri && <Code>{docOf(uri)}</Code>} {custom && <Badge>Your address</Badge>}</Muted>
        <div class="mt-2.5 flex flex-wrap items-center gap-2">
          {!uri ? <span class="flex items-center gap-1.5 text-muted"><TriangleAlert size={14} />The local pod is not running.</span>
            : state === null ? <span class="flex items-center gap-2 text-muted"><Spinner />Looking on the pod…</span>
            : state === 'there' ? <Button variant="primary" onClick={() => openPage(uri)}>Open</Button>
            : state === 'offline' ? <span class="flex items-center gap-1.5 text-warn"><TriangleAlert size={14} />The pod does not answer.</span>
            : !s.auth.webId ? <><Button onClick={() => store.setUi({ loginOpen: true })}><LogIn size={14} />Log in…</Button><span class="text-muted">{state === 'locked' ? 'This document is private.' : 'Nothing here yet. Log in as the owner of the pod to create it.'}</span></>
            : state === 'locked' ? <span class="flex items-center gap-1.5 text-warn"><TriangleAlert size={14} />Your login has no access to this document.</span>
            : custom ? <span class="flex items-center gap-1.5 text-warn"><TriangleAlert size={14} />There is no document at this address.</span>
            : <><Button variant="primary" disabled={busy} data-create={app} onClick={create}>Create</Button><span class="text-muted">Nothing here yet. This makes an empty one on your pod.</span></>}
          {busy && <Spinner />}
          <span class="flex-1" />
          {iri && plugins.canEdit && other === null && (custom ? <Button variant="ghost" onClick={() => point(null)}>Use the local pod</Button> : <Button variant="ghost" onClick={() => setOther('')}>Use another address…</Button>)}
        </div>
        {other !== null && (
          <form class="mt-2.5 flex gap-2" onSubmit={(e) => { e.preventDefault(); point(other.trim()) }}>
            <Input mono class="flex-1" aria-label={`Address of ${APPS[app].title}`} placeholder="https://…/index.ttl#this" value={other} onInput={(e) => setOther((e.target as HTMLInputElement).value)} />
            <Button type="submit" variant="primary">Use</Button>
            <IconButton label="Cancel" onClick={() => setOther(null)}><X size={15} /></IconButton>
          </form>
        )}
        {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      </div>
    </Section>
  )
}
