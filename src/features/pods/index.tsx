import { useEffect, useRef, useState } from 'preact/hooks'
import { Columns2, FolderPlus, Pencil, Plus } from 'lucide-preact'
import { store, useStore } from '../../store'
import { Button, Dialog, ErrorText, Field, Input, PageTitle, Segmented, Switch } from '../../ui/kit'
import { defineFeature } from '../types'
import { accounts } from '../accounts/accounts'
import { expand } from '../files'
import { countText } from '../files/engine/plan'
import type { Action } from '../files/engine/types'
import { encodeName, isFolder, nameOf, parentOf, segmentOf } from '../files/engine/url'
import { forget, label } from '../files/format'
import { openFileManager } from '../files/open'
import { Operation } from '../files/Operation'
import { knownPods, podSpaceFor, protectedRoots, type KnownPod, type Session } from '../files/sessions'
import { dropProblem, loadSaved, save, type PaneState, type Side } from './model'
import { Pane, type ItemAction } from './Pane'
import { Permissions } from './Permissions'
import { View } from './View'

type Open =
  | { kind: 'transfer'; from: Side; urls: string[]; folder: string; to: Side }
  | { kind: 'delete' | 'view' | 'permissions' | 'rename'; side: Side; urls: string[] }
  | { kind: 'new-folder'; side: Side; folder: string }
  | { kind: 'add-pod'; side: Side }

interface Drag { from: Side; urls: string[]; x: number; y: number; over: { folder: string; side: Side } | null; problem: string | null }

const other = (s: Side): Side => (s === 'left' ? 'right' : 'left')

function PodsPage() {
  const s = useStore()
  const [, redraw] = useState(0)
  useEffect(() => accounts.subscribe(() => redraw((n) => n + 1)), [])
  const [saved, setSaved] = useState(() => loadSaved(localStorage))
  const [revision, setRevision] = useState(0)
  const [open, setOpen] = useState<Open | null>(null)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])

  const pods: KnownPod[] = knownPods()
  for (const url of [...saved.added, saved.panes.left?.pod, saved.panes.right?.pod]) {
    if (url && !pods.some((p) => p.url === url)) pods.push({ url, label: url.replace(/^https?:\/\//, '').replace(/\/$/, '') })
  }
  const update = (patch: Partial<typeof saved>) => { const n = { ...saved, ...patch }; setSaved(n); save(localStorage, n) }
  const fallback = (side: Side): PaneState | null => {
    const pod = (side === 'right' ? pods.find((p) => p.url !== s.localBase && p.url !== store.config.remoteBase) : null) ?? pods[0]
    return pod ? { pod: pod.url, path: pod.url, session: 'auto' } : null
  }
  const pane = (side: Side) => saved.panes[side] ?? fallback(side)
  const setPane = (side: Side, st: PaneState) => update({ panes: { left: pane('left') ?? undefined, right: pane('right') ?? undefined, [side]: st } })
  const reload = () => setRevision((n) => n + 1)
  const sessionOf = (side: Side): Session => pane(side)?.session ?? 'auto'

  const onAction = (side: Side) => (a: ItemAction, urls: string[], folder: string) => {
    const target = pane(other(side))
    if (a === 'transfer') { if (target) setOpen({ kind: 'transfer', from: side, urls, folder: target.path, to: other(side) }) }
    else if (a === 'save') openFileManager({ source: urls[0], to: 'mac', sourceLogin: sessionOf(side) })
    else if (a === 'load') openFileManager({ target: folder, from: 'mac', targetLogin: sessionOf(side) })
    else if (a === 'new-folder') setOpen({ kind: 'new-folder', side, folder })
    else setOpen({ kind: a, side, urls })
  }

  /** Drag with the pointer: works the same in every web view and never leaves the window. */
  const onDragStart = (from: Side) => (e: PointerEvent, urls: string[]) => {
    stopDrag.current?.()
    const [x0, y0] = [e.clientX, e.clientY]
    let now: Drag | null = null
    const move = (ev: PointerEvent) => {
      if (!now && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
      ev.preventDefault()
      const at = document.elementFromPoint(ev.clientX, ev.clientY)
      const folder = at?.closest<HTMLElement>('.dk-pane [data-drop]')?.dataset.drop
      const side = at?.closest<HTMLElement>('.dk-pane')?.dataset.side as Side | undefined
      const over = folder && side ? { folder, side } : null
      now = { from, urls, x: ev.clientX, y: ev.clientY, over, problem: over ? dropProblem(urls, over.folder) : null }
      setDrag(now)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', key, true)
      stopDrag.current = null
      setDrag(null)
    }
    const up = () => {
      const d = now
      end()
      if (!d) return
      // The click after a drag would select the row under the pointer.
      const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault() }
      window.addEventListener('click', swallow, true)
      setTimeout(() => window.removeEventListener('click', swallow, true), 0)
      if (d.over && !d.problem) setOpen({ kind: 'transfer', from, urls: d.urls, folder: d.over.folder, to: d.over.side })
    }
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape' && now) { k.stopPropagation(); end() } }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', key, true)
    stopDrag.current = end
  }

  const close = () => { if (!busy) setOpen(null) }
  const render = (side: Side) => {
    const st = pane(side)
    return st && (
      <Pane key={side} side={side} state={st} pods={pods} showHidden={!saved.hidden} revision={revision}
        dropTarget={drag?.over && !drag.problem && drag.over.side === side ? drag.over.folder : null}
        onState={(n) => setPane(side, n)} onAddPod={() => setOpen({ kind: 'add-pod', side })} onAction={onAction(side)} onDragStart={onDragStart(side)} />
    )
  }

  return (
    <div class="flex h-[calc(100vh-190px)] min-h-90 flex-col px-1 pt-3 pb-1 text-[14px]/[1.5]">
      <div class="mb-1 flex items-center gap-4 [&_h1]:mb-0 [&_h1]:text-[20px]">
        <PageTitle><Columns2 size={20} class="text-accent" />Pod browser</PageTitle>
        <span class="flex-1 text-sm text-muted">Drag between the panes to copy or move.</span>
        <Switch label="Hide dot files" checked={saved.hidden} onChange={(hidden) => update({ hidden })} />
      </div>
      <div class="flex min-h-0 flex-1 gap-3">{render('left')}{render('right')}</div>

      {drag && (
        <div aria-hidden="true" class="pointer-events-none fixed z-70 max-w-70 truncate rounded-lg border border-border bg-bg px-2.5 py-1.5 text-sm shadow-pop" style={{ left: `${drag.x + 12}px`, top: `${drag.y + 8}px` }}>
          {drag.urls.length === 1 ? nameOf(drag.urls[0]) : `${drag.urls.length} items`}{drag.problem && <span class="text-bad"> · {drag.problem}</span>}
        </div>
      )}

      {open?.kind === 'transfer' && <Transfer open={open} session={sessionOf(open.from)} targetSession={sessionOf(open.to)} onBusy={setBusy} onClose={close} onDone={reload} />}
      {open?.kind === 'delete' && (
        <Dialog id="dk-pod-delete" class="w-150" title="Delete" onClose={close}>
          <Operation request={{ action: 'delete', jobs: open.urls.map((source) => ({ source })), source: podSpaceFor(sessionOf(open.side)) }} onBusy={setBusy} onClose={close} onDone={reload} />
        </Dialog>
      )}
      {open?.kind === 'rename' && <Rename url={open.urls[0]} session={sessionOf(open.side)} onBusy={setBusy} onClose={close} onDone={reload} />}
      {open?.kind === 'view' && <View url={open.urls[0]} session={sessionOf(open.side)} onClose={close} />}
      {open?.kind === 'permissions' && <Permissions url={open.urls[0]} pod={pane(open.side)!.pod} session={sessionOf(open.side)} onClose={() => setOpen(null)} />}
      {open?.kind === 'new-folder' && (
        <NameDialog title="New folder" icon={<FolderPlus size={18} class="text-accent" />} label={`Name, in ${label(open.folder)}`} button="Create" onClose={close} run={async (name) => {
          const url = open.folder + encodeName(name) + '/'
          const space = podSpaceFor(sessionOf(open.side))
          if ((await space.stat(url)) || (await space.stat(url.slice(0, -1)))) throw new Error('There is something with this name already')
          await space.mkdir(url)
          forget([url])
          setOpen(null)
          reload()
        }} />
      )}
      {open?.kind === 'add-pod' && (
        <NameDialog title="Add a pod" icon={<Plus size={18} class="text-accent" />} label="Address of the pod or of a folder in it" placeholder="https://name.example.org/" button="Add" mono onClose={close} run={async (input) => {
          const u = new URL(expand(input))
          const url = u.origin + (u.pathname.endsWith('/') ? u.pathname : u.pathname + '/')
          const n = { ...saved, added: [...new Set([...saved.added, url])], panes: { left: pane('left') ?? undefined, right: pane('right') ?? undefined, [open.side]: { pod: url, path: url, session: 'auto' } } }
          setSaved(n)
          save(localStorage, n)
          setOpen(null)
        }} />
      )}
    </div>
  )
}

function Transfer({ open, session, targetSession, onBusy, onClose, onDone }: { open: Extract<Open, { kind: 'transfer' }>; session: Session; targetSession: Session; onBusy: (b: boolean) => void; onClose: () => void; onDone: () => void }) {
  const [action, setAction] = useState<Action>('copy')
  const [running, setRunning] = useState(false)
  const [done, setDone] = useState(false)
  const jobs = open.urls.map((source) => ({ source, target: open.folder + segmentOf(source) + (isFolder(source) ? '/' : '') }))
  const n = countText(open.urls.filter((u) => !isFolder(u)).length, open.urls.filter(isFolder).length)
  return (
    <Dialog id="dk-pod-transfer" class="w-150" title={open.urls.length === 1 ? `Transfer ${nameOf(open.urls[0])}` : `Transfer ${n}`} onClose={onClose}>
      {!running && !done && <Segmented<Action> value={action} onChange={setAction} options={[{ value: 'copy', label: 'Copy (keep the original)' }, { value: 'move', label: 'Move (delete the original)' }]} />}
      <Operation request={{ action, jobs, source: podSpaceFor(session), target: podSpaceFor(targetSession), targetSession }}
        onBusy={(b) => { setRunning(b); onBusy(b) }} onClose={onClose} onDone={() => { setDone(true); onDone() }} />
    </Dialog>
  )
}

function Rename({ url, session, onBusy, onClose, onDone }: { url: string; session: Session; onBusy: (b: boolean) => void; onClose: () => void; onDone: () => void }) {
  const [target, setTarget] = useState<string | null>(null)
  if (protectedRoots().includes(url)) return <Dialog title="Rename" onClose={onClose}><ErrorText>This is the root of a pod. It cannot be renamed.</ErrorText></Dialog>
  if (!target) {
    return <NameDialog title={`Rename ${nameOf(url)}`} icon={<Pencil size={18} class="text-accent" />} label="New name" value={nameOf(url)} button="Continue" onClose={onClose} run={async (name) => {
      const t = parentOf(url)! + encodeName(name) + (isFolder(url) ? '/' : '')
      if (t === url) throw new Error('This is the name it has already')
      const space = podSpaceFor(session)
      const bare = t.replace(/\/$/, '')
      if ((await space.stat(bare)) || (await space.stat(bare + '/'))) throw new Error('There is something with this name already')
      setTarget(t)
    }} />
  }
  const space = podSpaceFor(session)
  return (
    <Dialog id="dk-pod-rename" class="w-150" title={`Rename ${nameOf(url)} to ${nameOf(target)}`} onClose={onClose}>
      <p class="mb-1 text-sm text-muted">Pods have no rename. The {isFolder(url) ? 'folder' : 'file'} is copied to the new name, compared, and then deleted under the old one. Links to the old address stop working.</p>
      <Operation request={{ action: 'move', jobs: [{ source: url, target }], source: space, target: space, targetSession: session }} onBusy={onBusy} onClose={onClose} onDone={onDone} />
    </Dialog>
  )
}

function NameDialog(p: { title: string; icon: preact.JSX.Element; label: string; value?: string; placeholder?: string; button: string; mono?: boolean; onClose: () => void; run: (v: string) => Promise<void> }) {
  const [value, setValue] = useState(p.value ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLFormElement>(null)
  useEffect(() => { const i = box.current?.querySelector('input'); i?.focus(); i?.select() }, [])
  return (
    <Dialog id="dk-pod-name" title={p.title} icon={p.icon} onClose={p.onClose}>
      <form ref={box} onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setError(null)
        p.run(value).catch((x) => { setError((x as Error).message); setBusy(false) })
      }}>
        <Field label={p.label}><Input mono={p.mono} placeholder={p.placeholder} value={value} onInput={(e) => setValue((e.target as HTMLInputElement).value)} /></Field>
        {error && <ErrorText>{error}</ErrorText>}
        <div class="mt-3 flex justify-end gap-2"><Button onClick={p.onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !value.trim()}>{p.button}</Button></div>
      </form>
    </Dialog>
  )
}

export default defineFeature({
  id: 'pods',
  title: 'Pod browser',
  icon: Columns2,
  order: 21,
  page: PodsPage,
  menu: { label: 'Pod Browser' },
})
