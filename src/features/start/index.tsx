import { Bookmark, Clock, Database, House, IdCard, KeyRound } from 'lucide-preact'
import { useStore } from '../../store'
import { Card, Code, H2, LinkButton, Muted, Page, PageTitle } from '../../ui/kit'
import { defineFeature } from '../types'
import { features } from '../registry'
import { ago, go } from '../shared'

const list = 'divide-y divide-border border-b border-border [&>li]:flex [&>li]:min-w-0 [&>li]:justify-between [&>li]:gap-2.5 [&>li]:py-1.25 [&>li]:text-base'

function StartPage() {
  const s = useStore()
  const pod = s.pod
  const tools = features().filter((f) => !f.builtin && f.page)
  return (
    <Page>
      <PageTitle>Data Kitchen</PageTitle>
      <Muted>Browse and edit linked data: your Solid pods, the local offline pod and the web of data.</Muted>
      <div class="my-5 grid grid-cols-3 gap-3">
        <Card icon={<House size={20} />} title="Home" sub={s.config.home} onClick={go(s.config.home)} />
        <Card icon={<Database size={20} />} title="Local pod" disabled={pod?.state !== 'running'} sub={pod?.state === 'running' ? pod.podUrl ?? '' : `Local pod ${pod?.state ?? '…'}`} onClick={go('./')} />
        {s.auth.webId
          ? <Card icon={<IdCard size={20} />} title="My profile" sub={s.auth.webId} onClick={go(s.auth.webId)} />
          : <Card icon={<KeyRound size={20} />} title="Log in" sub="with your Solid identity provider" onClick={() => s.setUi({ loginOpen: true })} />}
        {tools.map((f) => {
          const Icon = f.icon
          return <Card key={f.id} icon={Icon ? <Icon size={20} /> : null} title={f.title} sub={`kitchen:${f.id}`} onClick={go(`kitchen:${f.id}`)} />
        })}
      </div>
      <div class="grid grid-cols-2 gap-7">
        <section>
          <H2><Bookmark size={15} />Bookmarks</H2>
          <ul class={list}>
            {s.config.bookmarks.map((b) => (
              <li key={b.id}><LinkButton class="max-w-[60%] shrink-0 truncate" onClick={go(b.uri)} title={b.uri}>{b.label}</LinkButton><span class="truncate text-right text-sm text-muted">{b.uri}</span></li>
            ))}
          </ul>
        </section>
        <section>
          <H2><Clock size={15} />Recent</H2>
          <ul class={list}>
            {s.state.recent.slice(0, 12).map((r) => (
              <li key={r.uri}><LinkButton class="max-w-[60%] shrink-0 truncate" onClick={go(r.uri)} title={r.uri}>{r.title}</LinkButton><span class="truncate text-right text-sm text-muted">{ago(r.visited)}</span></li>
            ))}
            {!s.state.recent.length && <li class="text-muted">Pages you visit appear here.</li>}
          </ul>
        </section>
      </div>
      <p class="mt-7 text-base text-muted">Tip: type <Code>./</Code> for the local pod, <Code>/</Code> for your remote pod, <Code>@foaf:Person</Code> for a vocabulary term, or any address.</p>
    </Page>
  )
}

export default defineFeature({ id: 'start', title: 'New Tab', icon: House, page: StartPage, builtin: true, order: 0 })
