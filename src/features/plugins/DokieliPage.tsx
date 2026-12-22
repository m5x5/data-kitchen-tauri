/** dokieli: articles on the pod, written in the dokieli editor in a web page tab. */
import { useEffect, useState } from 'preact/hooks'
import { FileText, LogIn } from 'lucide-preact'
import { routedFetch } from '../../solid'
import { store, useStore } from '../../store'
import { Button, Code, ErrorText, Field, Input, LinkButton, Muted, Page, PageTitle, Section, Spinner } from '../../ui/kit'
import { graphOf, parseTurtle, sym } from './rdf'
import { openWeb } from './run'
import { articleFile, dokieliArticle } from './solidos'

export function DokieliPage() {
  const s = useStore()
  const folder = s.localBase ? s.localBase + 'public/dokieli/' : null
  const [files, setFiles] = useState<string[] | null>(null)
  const [title, setTitle] = useState('')
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const list = async () => {
    if (!folder) return setFiles([])
    try {
      const r = await routedFetch()(folder, { headers: { Accept: 'text/turtle' }, cache: 'no-store' })
      if (!r.ok) return setFiles([])
      const g = graphOf(parseTurtle(await r.text(), folder).statements)
      setFiles(g.each(sym(folder), sym('http://www.w3.org/ns/ldp#contains')).map((n: any) => n.value).filter((u: string) => u.endsWith('.html')).sort())
    } catch { setFiles([]) }
  }
  useEffect(() => { if (!s.auth.busy) void list() }, [folder, s.auth.webId, s.auth.busy])

  const create = async () => {
    const name = articleFile(title)
    setBusy(true)
    setError(null)
    try {
      const url = folder + name
      const r = await routedFetch()(url, { method: 'PUT', headers: { 'Content-Type': 'text/html', 'If-None-Match': '*' }, body: dokieliArticle(title.trim()) })
      if (r.status === 412) throw new Error(`There is already an article called ${name}. Choose another title.`)
      if (r.status === 401 || r.status === 403) throw new Error('Your login may not write to this pod.')
      if (!r.ok) throw new Error(`The pod answered ${r.status}.`)
      setTitle('')
      await list()
      openWeb(url)
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  return (
    <Page>
      <PageTitle><FileText size={24} class="text-accent" />dokieli</PageTitle>
      <Muted>Write articles and notes that live on your pod. dokieli is a web app: it opens as a web page and does not get the login of Data Kitchen. To save from it, log in inside dokieli.</Muted>
      <Section title="New article">
        {!folder ? <Muted>The local pod is not running.</Muted> : !s.auth.webId ? (
          <div class="flex items-center gap-2"><Button onClick={() => store.setUi({ loginOpen: true })}><LogIn size={14} />Log in…</Button><Muted>Creating an article needs a login as the owner of the pod.</Muted></div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (title.trim() && !busy) void create() }}>
            <Field label="Title"><Input class="w-full" id="dk-dokieli-title" value={title} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} /></Field>
            <div class="flex items-center gap-2"><Button type="submit" variant="primary" disabled={!title.trim() || busy}>Create and open</Button>{busy && <Spinner />}</div>
          </form>
        )}
        {folder && <Muted class="mt-2 text-sm">Articles go to <Code>{folder}</Code>, where everyone who can reach this pod may read them.</Muted>}
        {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      </Section>
      <Section title="Your articles">
        {files === null ? <Spinner /> : files.length ? (
          <ul class="flex flex-col gap-1">{files.map((u) => <li key={u}><LinkButton onClick={() => openWeb(u)}>{decodeURIComponent(u.split('/').pop()!)}</LinkButton></li>)}</ul>
        ) : <Muted>No articles yet.</Muted>}
      </Section>
      <Section title="Open a document">
        <form class="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (/^https?:\/\/\S+$/.test(address.trim())) { setError(null); openWeb(address.trim()) } else setError('Enter the full address of the document.') }}>
          <Input mono class="flex-1" aria-label="Address of a dokieli document" placeholder="https://…" value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} />
          <Button type="submit">Open</Button>
        </form>
        <Muted class="mt-2 text-sm">Examples and help: <LinkButton onClick={() => openWeb('https://dokie.li/')}>dokie.li</LinkButton></Muted>
      </Section>
    </Page>
  )
}
