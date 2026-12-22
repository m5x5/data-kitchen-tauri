/** One pane of the pod browser: a pod, the login that is used for it, a folder and its contents. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { ArrowLeftRight, ArrowUp, CircleAlert, Download, Eye, FileText, Folder, FolderPlus, LogIn, Pencil, RotateCw, ShieldCheck, Trash2, Upload } from 'lucide-preact'
import { Button, cn, ErrorText, IconButton, Input, Muted, Spinner } from '../../ui/kit'
import { store } from '../../store'
import { SpaceError, type Entry } from '../files/engine/types'
import { nameOf, parentOf } from '../files/engine/url'
import { bytesText } from '../files/format'
import { podSpaceFor, sessions, shortId, webIdFor, type KnownPod } from '../files/sessions'
import { crumbs, NONE, select, visible, type PaneState, type Selection, type Side } from './model'

export type ItemAction = 'view' | 'transfer' | 'rename' | 'permissions' | 'save' | 'delete' | 'new-folder' | 'load'

export interface PaneProps {
  side: Side
  state: PaneState
  pods: KnownPod[]
  showHidden: boolean
  /** Counts up when a folder may have changed. */
  revision: number
  dropTarget: string | null
  onState: (s: PaneState) => void
  onAddPod: () => void
  onAction: (a: ItemAction, urls: string[], folder: string) => void
  onDragStart: (e: PointerEvent, urls: string[]) => void
}

export function Pane(p: PaneProps) {
  const { state, side } = p
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<Selection>(NONE)
  const [again, setAgain] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const shownFor = useRef('')
  const who = webIdFor(state.session, state.path)
  const autoWho = webIdFor('auto', state.path)

  useEffect(() => {
    let on = true
    const place = state.path + ' ' + state.session
    if (shownFor.current !== place) { setEntries(null); setSel(NONE); setFilter('') }
    setLoading(true)
    podSpaceFor(state.session).list(state.path).then((l) => {
      if (!on) return
      shownFor.current = place
      if (!l) { setEntries(null); setError({ status: 404, message: 'This folder does not exist.' }) } else {
        setEntries(l.entries)
        setError(null)
        setSel((s) => ({ ...s, urls: s.urls.filter((u) => l.entries.some((e) => e.url === u)) }))
      }
      setLoading(false)
    }, (e) => {
      if (!on) return
      setEntries(null)
      setError({ status: (e as SpaceError).status, message: (e as Error).message })
      setLoading(false)
    })
    return () => { on = false }
  }, [state.path, state.session, p.revision, again, who])

  const shown = useMemo(() => visible(entries ?? [], filter, p.showHidden), [entries, filter, p.showHidden])
  const urls = sel.urls.filter((u) => shown.some((e) => e.url === u))
  const one = urls.length === 1 ? urls[0] : null
  const go = (path: string) => p.onState({ ...state, path })
  const open = (url: string) => (url.endsWith('/') ? go(url) : p.onAction('view', [url], state.path))
  const up = state.path !== state.pod ? parentOf(state.path) : null
  const act = (a: ItemAction, u = urls) => p.onAction(a, u, state.path)

  const onKey = (e: KeyboardEvent) => {
    if (e.target !== list.current) return
    const i = shown.findIndex((x) => x.url === sel.focus)
    const to = (n: number) => {
      const x = shown[Math.max(0, Math.min(shown.length - 1, n))]
      if (!x) return
      setSel(select(shown, sel, x.url, { shift: e.shiftKey }))
      list.current?.querySelector(`[data-url="${CSS.escape(x.url)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    const map: Record<string, () => void> = {
      ArrowDown: () => (e.metaKey ? sel.focus && open(sel.focus) : to(i + 1)),
      ArrowUp: () => (e.metaKey ? up && go(up) : to(i < 0 ? 0 : i - 1)),
      Home: () => to(0),
      End: () => to(shown.length - 1),
      Enter: () => sel.focus && open(sel.focus),
      ' ': () => sel.focus && setSel(select(shown, sel, sel.focus, { meta: true })),
      Backspace: () => (e.metaKey ? urls.length && act('delete') : up && go(up)),
      Delete: () => urls.length && act('delete'),
      F2: () => one && act('rename'),
    }
    if (e.key.toLowerCase() === 'a' && e.metaKey) { e.preventDefault(); return setSel({ urls: shown.map((x) => x.url), anchor: sel.anchor, focus: sel.focus }) }
    const fn = map[e.key]
    if (fn) { e.preventDefault(); fn() }
  }

  const logins = sessions()
  const control = 'h-7.5 min-w-0 rounded-[7px] border border-border bg-input px-2 text-sm text-fg'
  const tool = (a: ItemAction, name: string, icon: preact.JSX.Element, on: boolean) => <IconButton size="icon-sm" label={name} disabled={!on} data-act={a} onClick={() => act(a)}>{icon}</IconButton>

  return (
    <section aria-label={`${side === 'left' ? 'Left' : 'Right'} pane`} data-side={side} class={cn('dk-pane flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-chrome-2', p.dropTarget === state.path ? 'border-accent ring-3 ring-ring' : 'border-border')}>
      <header class="flex flex-col gap-1.5 border-b border-border p-2">
        <div class="flex items-center gap-1.5">
          <select aria-label="Pod" class={cn(control, 'flex-1 font-medium')} value={state.pod} onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value
            if (v === '+') { (e.target as HTMLSelectElement).value = state.pod; p.onAddPod() } else p.onState({ pod: v, path: v, session: 'auto' })
          }}>
            {p.pods.map((x) => <option key={x.url} value={x.url}>{x.label}</option>)}
            <option value="+">Add a pod…</option>
          </select>
          {logins.length ? (
            <select aria-label="Login for this pane" title={who ?? 'Not logged in'} class={cn(control, 'max-w-44')} value={state.session} onChange={(e) => p.onState({ ...state, session: (e.target as HTMLSelectElement).value })}>
              <option value="auto">Automatic: {autoWho ? shortId(autoWho) : 'nobody'}</option>
              {logins.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              {state.session !== 'auto' && !logins.some((l) => l.id === state.session) && <option value={state.session}>Logged out</option>}
            </select>
          ) : <Button size="toolbar" onClick={() => store.setUi({ loginOpen: true })}><LogIn size={14} />Log in</Button>}
          <IconButton size="icon-sm" label="Reload" onClick={() => setAgain(again + 1)}>{loading ? <Spinner /> : <RotateCw size={14} />}</IconButton>
        </div>
        <div class="flex items-center gap-1">
          <IconButton size="icon-sm" label="Up one folder" disabled={!up} onClick={() => up && go(up)}><ArrowUp size={14} /></IconButton>
          <nav aria-label="Folder" class="flex min-w-0 flex-1 flex-wrap items-center text-sm">
            {crumbs(state.pod, state.path).map((c, i, all) => (
              <span key={c.url} class="flex min-w-0 items-center">
                {i > 0 && <span class="px-0.5 text-muted">/</span>}
                <button type="button" aria-current={i === all.length - 1 ? 'page' : undefined} title={c.url} class={cn('max-w-40 truncate rounded px-1 py-0.5 hover:bg-hover', i === all.length - 1 ? 'font-medium' : 'text-accent')} onClick={() => go(c.url)}>{c.label}</button>
              </span>
            ))}
          </nav>
          <Input aria-label="Filter" placeholder="Filter" class="!h-7 w-24 !text-sm" value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
        </div>
        <div role="toolbar" aria-label="Actions" class="flex flex-wrap items-center gap-0.5">
          {tool('view', 'View', <Eye size={15} />, !!one && !one.endsWith('/'))}
          {tool('transfer', `Copy or move to the ${side === 'left' ? 'right' : 'left'} pane`, <ArrowLeftRight size={15} />, urls.length > 0)}
          {tool('rename', 'Rename (F2)', <Pencil size={15} />, !!one)}
          <IconButton size="icon-sm" label={one ? 'Permissions' : 'Permissions of this folder'} disabled={urls.length > 1 || !entries} data-act="permissions" onClick={() => act('permissions', [one ?? state.path])}><ShieldCheck size={15} /></IconButton>
          {tool('save', 'Save to this Mac', <Download size={15} />, !!one)}
          {tool('delete', 'Delete', <Trash2 size={15} />, urls.length > 0)}
          <span class="mx-1 h-4 w-px bg-border" />
          {tool('new-folder', 'New folder', <FolderPlus size={15} />, !!entries)}
          {tool('load', 'Load files from this Mac', <Upload size={15} />, !!entries)}
          <span class="flex-1 text-right text-xs text-muted" aria-live="polite">{urls.length ? `${urls.length} of ${shown.length} selected` : entries ? `${shown.length} item${shown.length === 1 ? '' : 's'}` : ''}</span>
        </div>
      </header>
      {error ? (
        <div class="p-4">
          <ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" />{error.status === 401 ? 'This folder is private. Log in to see it.' : error.status === 403 ? `${who ? 'This login' : 'You'} may not see this folder.` : `The folder cannot be shown: ${error.message}`}</ErrorText>
          <div class="mt-3 flex gap-2">
            {error.status === 401 && <Button onClick={() => store.setUi({ loginOpen: true })}><LogIn size={14} />Log in</Button>}
            <Button onClick={() => setAgain(again + 1)}>Try again</Button>
          </div>
        </div>
      ) : (
        <ul ref={list} role="listbox" aria-multiselectable="true" aria-label={`Contents of ${nameOf(state.path)}`} aria-busy={loading} tabIndex={0} data-drop={state.path}
          aria-activedescendant={sel.focus ? `${side}-${shown.findIndex((x) => x.url === sel.focus)}` : undefined}
          class="m-0 min-h-0 flex-1 list-none overflow-auto p-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onKeyDown={onKey} onPointerDown={(e) => { if (e.target === e.currentTarget) setSel(NONE) }}>
          {shown.map((e, i) => {
            const on = urls.includes(e.url)
            return (
              <li key={e.url} id={`${side}-${i}`} role="option" aria-selected={on} data-url={e.url} data-drop={e.container ? e.url : undefined} title={nameOf(e.url)}
                class={cn('flex h-7 items-center gap-2 rounded-md px-2 text-base', on ? 'bg-accent-soft' : 'hover:bg-hover', p.dropTarget === e.url && 'ring-2 ring-accent ring-inset', sel.focus === e.url && !on && 'outline-1 outline-border')}
                onPointerDown={(ev) => {
                  if (ev.button !== 0) return
                  const keep = on && !ev.shiftKey && !ev.metaKey
                  const nextSel = keep ? { ...sel, focus: e.url } : select(shown, { ...sel, urls }, e.url, { shift: ev.shiftKey, meta: ev.metaKey })
                  setSel(nextSel)
                  if (nextSel.urls.includes(e.url)) p.onDragStart(ev, keep ? urls : nextSel.urls)
                }}
                onClick={(ev) => { if (!ev.shiftKey && !ev.metaKey) setSel(select(shown, sel, e.url, {})) }}
                onDblClick={() => open(e.url)}>
                {e.container ? <Folder size={15} class="shrink-0 fill-accent-soft text-accent" /> : <FileText size={15} class="shrink-0 text-muted" />}
                <span class="min-w-0 flex-1 truncate">{nameOf(e.url)}</span>
                {e.size != null && <span class="shrink-0 text-xs text-muted">{bytesText(e.size)}</span>}
                {e.modified && <span class="hidden w-24 shrink-0 text-right text-xs text-muted lg:inline">{new Date(e.modified).toLocaleDateString('en', { dateStyle: 'medium' })}</span>}
              </li>
            )
          })}
          {entries && !shown.length && <li role="presentation" class="p-3"><Muted>{entries.length ? 'Nothing matches the filter.' : 'This folder is empty. Drop files from the other pane here.'}</Muted></li>}
          {!entries && loading && <li role="presentation" class="flex items-center gap-2 p-3 text-muted"><Spinner />Loading…</li>}
        </ul>
      )}
    </section>
  )
}
