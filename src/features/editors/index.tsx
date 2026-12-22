import { render } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { CircleAlert, ExternalLink, FilePen, Plus, Trash2, Upload, X } from 'lucide-preact'
import { inTauri } from '../../backend'
import { checkName } from '../../core/check'
import { Badge, Button, Code, Dialog, Field, IconButton, Input, LinkButton, Muted, Page, PageTitle, Section, Spinner, cn } from '../../ui/kit'
import { ago, go } from '../shared'
import { defineFeature } from '../types'
import { changeApps, closeEdit, init, openEditorSettings, push, relaunch, resolveConflict, showConflict, useEdits, type OpenEdit } from './edits'
import { lineDiff } from './sync'

const LABEL: Record<OpenEdit['state'], string> = { open: 'Open', uploading: 'Uploading…', uploaded: 'Uploaded', conflict: 'Changed on the server', error: 'Not uploaded', unsent: 'Not uploaded (from last time)' }

function EditRow({ e }: { e: OpenEdit }) {
  const [sure, setSure] = useState(false)
  const pending = e.state === 'error' || e.state === 'conflict' || e.state === 'unsent'
  return (
    <li class="flex flex-wrap items-center gap-2 border-b border-border py-2 last:border-b-0">
      <span class="min-w-0 flex-1">
        <LinkButton data-uri={e.uri} class="font-medium" onClick={go(e.uri)}>{e.fileName}</LinkButton>
        <span class="block truncate text-sm text-muted" title={e.uri}>{e.uri}</span>
        {e.message && <span role="alert" class="block text-sm text-bad">{e.message}</span>}
      </span>
      {e.state === 'uploading' ? <Spinner /> : null}
      <span class={cn('text-sm', pending ? 'text-bad' : 'text-muted')}>{pending || e.state === 'uploading' ? LABEL[e.state] : <Badge tone={e.state === 'uploaded' ? 'ok' : 'accent'}>{LABEL[e.state]}</Badge>}</span>
      <span class="text-sm text-muted">{e.editor.name}, {ago(e.started)}</span>
      {e.state === 'conflict' && <Button size="sm" variant="primary" onClick={() => showConflict(e.id)}>Decide…</Button>}
      {(e.state === 'error' || e.state === 'unsent') && <Button size="sm" variant="primary" onClick={() => push(e.id)}><Upload size={13} />Upload</Button>}
      <Button size="sm" onClick={() => relaunch(e.id)}><ExternalLink size={13} />Open again</Button>
      {sure
        ? <Button size="sm" variant="danger" onClick={() => closeEdit(e.id, true)}>Discard my changes?</Button>
        : <IconButton size="icon-sm" label="Stop editing" onClick={() => (pending ? setSure(true) : closeEdit(e.id))}><X size={14} /></IconButton>}
    </li>
  )
}

function EditsPage() {
  const { edits, apps } = useEdits()
  return (
    <Page>
      <PageTitle><FilePen size={24} />External edits</PageTitle>
      <Muted>Resources open in other apps. Each save is uploaded with your login, as long as nobody else changed the resource in the meantime.</Muted>
      {edits.length
        ? <ul class="mt-4 rounded-xl border border-border bg-chrome-2 px-4">{edits.map((e) => <EditRow key={e.id} e={e} />)}</ul>
        : <div class="mt-6 rounded-xl border border-border bg-chrome-2 p-5"><Muted>Nothing is being edited. Right-click a file or link and choose “Edit with …”.</Muted></div>}
      <div class="mt-4"><Button onClick={openEditorSettings}>{apps.length ? 'Change editors…' : 'Choose editors…'}</Button></div>
    </Page>
  )
}

function EditorSettings() {
  const { apps } = useEdits()
  return (
    <Section title="External editors" icon={<FilePen size={16} />} id="editors">
      <Muted>Apps offered as “Edit with …” in the context menu. You choose them here; pods and imported settings cannot add any.</Muted>
      <ul class="my-2.5 flex flex-col gap-2">
        {apps.map((a) => (
          <li key={a.path} class="flex items-center gap-2">
            <Input class="w-45" aria-label={`Name of ${a.path}`} value={a.name} check={checkName} onSave={(name) => changeApps('editor_rename', { path: a.path, name })} />
            <span class="min-w-0 flex-1 truncate text-sm text-muted" title={a.path}>{a.path}</span>
            <IconButton size="icon-sm" variant="danger" label={`Remove ${a.name}`} onClick={() => changeApps('editor_remove', { path: a.path })}><Trash2 size={14} /></IconButton>
          </li>
        ))}
      </ul>
      <Button id="dk-editor-add" disabled={!inTauri} onClick={() => changeApps('editor_add')}><Plus size={14} />Add an app…</Button>
    </Section>
  )
}

const WHY = {
  changed: 'Somebody (or another app) changed this resource after you opened it. Nothing was overwritten.',
  deleted: 'This resource was deleted after you opened it.',
  'no-version': 'This server does not say which version of the resource it has, so Data Kitchen cannot rule out that your upload replaces somebody else’s change.',
}

function ConflictDialog({ e }: { e: OpenEdit }) {
  const [busy, setBusy] = useState(false)
  const diff = useMemo(() => {
    if (!e.server || !e.mine) return null
    const dec = new TextDecoder('utf-8', { fatal: true })
    try { return lineDiff(dec.decode(e.server.data), dec.decode(e.mine.data)) } catch { return null }
  }, [e.server, e.mine])
  const act = (how: 'mine' | 'server' | 'copy') => async () => { setBusy(true); await resolveConflict(e.id, how); setBusy(false) }
  const kind = e.conflict!.kind
  return (
    <Dialog id="dk-edit-conflict" class="w-180" icon={<CircleAlert size={18} class="text-warn" />} title={kind === 'no-version' ? `Upload ${e.fileName}?` : `${e.fileName} changed on the server`} onClose={() => showConflict(null)}>
      <Muted>{WHY[kind]}</Muted>
      {diff && (
        <>
          <p class="mt-3 mb-1 text-sm text-muted"><span class="text-bad">− on the server</span> <span class="ml-3 text-ok">+ in your file</span></p>
          <pre class="max-h-72 overflow-auto rounded-lg border border-border bg-chrome p-2 font-mono text-[11.5px]/[1.5]">
            {diff.map((l, i) => <div key={i} class={cn('whitespace-pre-wrap', l.op === '-' && 'text-bad', l.op === '+' && 'text-ok')}>{l.op} {l.text}</div>)}
          </pre>
        </>
      )}
      {!diff && e.server && <p class="mt-3 text-base">On the server: {e.server.data.length.toLocaleString('en')} bytes. Your file: {e.mine?.data.length.toLocaleString('en')} bytes.</p>}
      <div class="mt-4 flex flex-wrap items-center gap-2">
        {kind !== 'deleted' && <Button variant="primary" disabled={busy} onClick={act('copy')} data-act="copy">Save mine as a copy</Button>}
        <Button disabled={busy} onClick={act('mine')} data-act="mine">{kind === 'deleted' ? 'Create it again with my version' : 'Replace with my version'}</Button>
        <Button variant="danger" disabled={busy} onClick={act('server')} data-act="server">{kind === 'deleted' ? 'Discard my file' : 'Discard mine, use the server’s'}</Button>
        <span class="flex-1" />
        <Button variant="ghost" onClick={() => showConflict(null)}>Decide later</Button>
        {busy && <Spinner />}
      </div>
      <p class="mt-3 text-sm text-muted">Address: <Code>{e.uri}</Code></p>
    </Dialog>
  )
}
function Conflicts() {
  const { dialog } = useEdits()
  return dialog ? <ConflictDialog key={dialog.id} e={dialog} /> : null
}

export default defineFeature({
  id: 'editors',
  title: 'External edits',
  icon: FilePen,
  page: EditsPage,
  settings: EditorSettings,
  order: 40,
  init: async () => {
    const host = document.createElement('div')
    document.getElementById('dk-overlay')!.append(host)
    render(<Conflicts />, host)
    await init()
  },
})
