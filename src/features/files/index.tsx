import { useEffect, useRef, useState } from 'preact/hooks'
import { FolderOpen, FolderSync, HardDrive } from 'lucide-preact'
import { invoke } from '@tauri-apps/api/core'
import { inTauri } from '../../backend'
import { expandUri } from '../../core/uri'
import { store, useStore } from '../../store'
import { tabs } from '../../tabs'
import { Button, Code, ErrorText, Field, Input, Muted, Page, PageTitle, Section, Segmented } from '../../ui/kit'
import { defineFeature, type PageProps } from '../types'
import { accounts } from '../accounts/accounts'
import { localUrl, type Picked, type PickKind } from './engine/local'
import { resolveJob } from './engine/plan'
import type { Action, Job } from './engine/types'
import { isFolder, parentOf, segmentOf } from './engine/url'
import { label, rememberPicked } from './format'
import { Operation, type OperationRequest } from './Operation'
import { readPrefill } from './open'
import { sessions, spaceFor, type Session } from './sessions'

type Place = 'pod' | 'mac'

export async function pick(kind: PickKind, name?: string): Promise<Picked[]> {
  if (!inTauri) throw new Error('Files on this Mac need the desktop app')
  const list = await invoke<Picked[]>('files_pick', { kind, name })
  list.forEach(rememberPicked)
  return list
}

export function expand(input: string): string {
  const r = expandUri(input, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
  if (!r.ok) throw new Error(r.error)
  if (!/^https?:/.test(r.uri)) throw new Error('This is a page of the app, not a file')
  return r.uri
}

const val = (e: Event) => (e.target as HTMLInputElement).value

function FilesPage({ tab }: PageProps) {
  const uri = tab.history.current
  return <Page class="max-w-180"><FileManager key={uri} uri={uri} /></Page>
}

function FileManager({ uri }: { uri: string | null }) {
  useStore()
  const [, redraw] = useState(0)
  useEffect(() => accounts.subscribe(() => redraw((n) => n + 1)), [])
  const [pre] = useState(() => readPrefill(uri))
  const [action, setAction] = useState<Action>(pre.action ?? 'copy')
  const [from, setFrom] = useState<Place>(pre.from ?? 'pod')
  const [to, setTo] = useState<Place>(pre.to ?? 'pod')
  const [source, setSource] = useState(pre.source ?? '')
  const [target, setTarget] = useState(pre.target ?? '')
  const [sourceAs, setSourceAs] = useState<Session>(pre.sourceLogin ?? 'auto')
  const [targetAs, setTargetAs] = useState<Session>(pre.targetLogin ?? 'auto')
  const [load, setLoad] = useState<Picked[]>([])
  const [request, setRequest] = useState<OperationRequest | null>(null)
  const [finished, setFinished] = useState(false)
  const planBox = useRef<HTMLDivElement>(null)
  // The plan appears below the form: bring it into view.
  useEffect(() => {
    setFinished(false)
    const t = request && setTimeout(() => planBox.current?.scrollIntoView({ block: 'start' }), 60)
    return () => { if (t) clearTimeout(t) }
  }, [request])
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const logins = sessions()
  const fromMac = action === 'copy' && from === 'mac'
  const toMac = action === 'copy' && to === 'mac'

  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setRequest(null); setError(null) }
  const choose = (kind: PickKind) => pick(kind).then((l) => { if (l.length) edit(setLoad)(l) }, (e) => setError(String((e as Error)?.message ?? e)))

  const check = async () => {
    setError(null)
    setRequest(null)
    setChecking(true)
    try {
      let jobs: Job[]
      let src = 'auto' as Session
      if (fromMac) {
        if (!load.length) throw new Error('Choose files or a folder on this Mac first')
        const t = expand(target)
        // A picked folder becomes the target folder; picked files go into it.
        jobs = await Promise.all(load.map((p) => resolveJob(spaceFor(localUrl(p), 'auto'), localUrl(p), p.folder ? t : isFolder(t) || load.length > 1 ? (isFolder(t) ? t : t + '/') : t)))
      } else {
        src = sourceAs
        const s = (await resolveJob(spaceFor(expand(source), src), expand(source))).source
        if (action === 'delete') jobs = [{ source: s }]
        else if (toMac) {
          const [p] = await pick(isFolder(s) ? 'save-folder' : 'save-file', decodeURIComponent(segmentOf(s)) || 'index')
          if (!p) return
          jobs = [{ source: s, target: p.folder ? localUrl(p) + (segmentOf(s) || 'pod') + '/' : localUrl(p) }]
        } else {
          if (!target.trim()) throw new Error('Enter a target')
          jobs = [await resolveJob(spaceFor(s, src), s, expand(target))]
        }
      }
      setRequest({ action, jobs, source: spaceFor(jobs[0].source, src), target: jobs[0].target ? spaceFor(jobs[0].target, targetAs) : undefined, targetSession: targetAs })
    } catch (e) {
      setError((e as Error)?.message ?? String(e))
    } finally {
      setChecking(false)
    }
  }

  const as = (value: Session, set: (s: Session) => void, name: string) => (logins.length > 1 || value !== 'auto') && (
    <select aria-label={`Login for the ${name}`} class="h-8 max-w-48 rounded-[7px] border border-border bg-input px-2 text-sm text-fg" value={value} onChange={(e) => edit(set)(val(e))}>
      <option value="auto">Matching login</option>
      {logins.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
      {value !== 'auto' && !logins.some((l) => l.id === value) && <option value={value}>Logged out</option>}
    </select>
  )
  const place = (value: Place, set: (p: Place) => void) => action === 'copy' && (
    <Segmented<Place> value={value} onChange={edit(set)} options={[{ value: 'pod', label: 'Pod or web' }, { value: 'mac', label: 'This Mac' }]} />
  )
  const after = request?.jobs[0]?.target ?? (request?.jobs[0] ? parentOf(request.jobs[0].source) : null)

  return (
    <>
      <PageTitle><FolderSync size={24} class="text-accent" />File manager</PageTitle>
      <Muted>Copy, move or delete files and folders in pods, or save and load them on this Mac. Folder addresses end in <Code>/</Code>. The shortcuts of the address bar work: <Code>./</Code> for the local pod, <Code>/</Code> for the remote pod.</Muted>
      <form onSubmit={(e) => { e.preventDefault(); void check() }}>
        <fieldset disabled={busy} class="m-0 min-w-0 border-0 p-0">
          <Section title="What to do">
            <Segmented<Action> value={action} onChange={edit(setAction)} options={[{ value: 'copy', label: 'Copy' }, { value: 'move', label: 'Move' }, { value: 'delete', label: 'Delete' }]} />
            <Field label={action === 'delete' ? 'Delete this' : 'Source'}>
              <div class="flex flex-wrap items-center gap-2">
                {place(from, setFrom)}
                {fromMac ? (
                  <>
                    <Button onClick={() => void choose('open-files')}><HardDrive size={14} />Choose files…</Button>
                    <Button onClick={() => void choose('open-folder')}><FolderOpen size={14} />Choose folder…</Button>
                  </>
                ) : (
                  <><Input id="dk-file-source" mono class="min-w-60 flex-1" placeholder="./public/notes/" value={source} onInput={(e) => edit(setSource)(val(e))} />{as(sourceAs, setSourceAs, 'source')}</>
                )}
              </div>
            </Field>
            {fromMac && load.length > 0 && <ul class="text-sm">{load.map((p) => <li key={p.token} class="font-mono text-[12px] [overflow-wrap:anywhere]">{label(localUrl(p))}</li>)}</ul>}
            {action !== 'delete' && (
              <Field label="Target" hint={toMac ? 'You choose the place on this Mac in the next step.' : 'A folder goes to exactly this address. A file goes into a folder address under its own name.'}>
                <div class="flex flex-wrap items-center gap-2">
                  {place(to, setTo)}
                  {!toMac && <><Input id="dk-file-target" mono class="min-w-60 flex-1" placeholder="./private/notes/" value={target} onInput={(e) => edit(setTarget)(val(e))} />{as(targetAs, setTargetAs, 'target')}</>}
                </div>
              </Field>
            )}
            {error && <ErrorText>{error}</ErrorText>}
            <Button type="submit" variant={request ? 'default' : 'primary'} disabled={checking} class="dk-file-check mt-1">{checking ? 'Checking…' : 'Show plan'}</Button>
          </Section>
        </fieldset>
      </form>
      {request && (
        <div ref={planBox} class="scroll-mt-2"><Section title={finished ? 'Result' : 'Plan'}>
          <Operation request={request} onBusy={(b) => { setBusy(b); if (b) setFinished(false) }} onDone={() => setFinished(true)} onClose={() => setRequest(null)}
            actions={after && /^https?:/.test(after) ? <Button onClick={() => tabs.open(after)}>Open {isFolder(after) ? 'folder' : 'file'}</Button> : null} />
        </Section></div>
      )}
    </>
  )
}

export { openFileManager } from './open'

export default defineFeature({
  id: 'files',
  title: 'File manager',
  icon: FolderSync,
  order: 20,
  page: FilesPage,
  menu: { label: 'File Manager' },
})
