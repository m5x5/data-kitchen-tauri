/** Pieces that the copy and the sync view share. */
import type { ComponentChildren } from 'preact'
import { useEffect, useReducer, useRef, useState } from 'preact/hooks'
import { ArrowUp, CircleAlert, Folder, LogIn, TriangleAlert, WifiOff } from 'lucide-preact'
import { expandUri } from '../../core/uri'
import { store, useStore } from '../../store'
import { Button, cn, Dialog, ErrorText, Field, IconButton, Input, Spinner } from '../../ui/kit'
import { Select, useAccounts } from '../accounts/parts'
import { bytesText, label } from '../files/format'
import { podSpaceFor, shortId, webIdFor } from '../files/sessions'
import { offline, ownPods } from './app'
import { overlap, parentOf, plural, readable, what } from './login'
import type { Sizes } from './rehearse'

export const message = (e: unknown) => ((e as Error)?.name === 'AbortError' ? 'Cancelled.' : String((e as Error)?.message ?? e))
export const value = (e: Event) => (e.target as HTMLInputElement).value

/** A typed address or shortcut ("./notes/") in full. */
export function expand(input: string): string {
  const r = expandUri(input.trim(), { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
  if (!r.ok) throw new Error(r.error)
  if (!/^https?:/.test(r.uri)) throw new Error('This is not an address in a pod.')
  return new URL(r.uri).href.replace(/[?#].*$/, '')
}
export const tryExpand = (input: string): string | null => { try { return input.trim() ? expand(input) : null } catch { return null } }

/** Redraws when logins, the local pod or the connection change. */
export function useApp() {
  useStore()
  useAccounts()
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const f = () => redraw(0)
    window.addEventListener('online', f)
    window.addEventListener('offline', f)
    return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f) }
  }, [])
}

export function LogInFirst({ children }: { children: ComponentChildren }) {
  return (
    <div class="my-6">
      <p class="text-base">{children}</p>
      <Button class="mt-3" onClick={() => store.setUi({ loginOpen: true })}><LogIn size={14} />Log in</Button>
    </div>
  )
}

export function Note({ tone = 'warn', children }: { tone?: 'warn' | 'bad'; children: ComponentChildren }) {
  return <p class="my-2 flex items-start gap-2 text-base"><TriangleAlert size={15} class={cn('mt-1 shrink-0', tone === 'bad' ? 'text-bad' : 'text-warn')} /><span class="min-w-0 [overflow-wrap:anywhere]">{children}</span></p>
}

export function Offline({ urls }: { urls: string[] }) {
  return offline(...urls) ? <p aria-live="polite" class="my-2 flex items-center gap-2 text-base"><WifiOff size={15} class="shrink-0 text-warn" />This Mac is offline.</p> : null
}

export const Failure = ({ children }: { children: ComponentChildren }) => <ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" /><span>{children}</span></ErrorText>

/** The person who acts on an address, or that nobody does. */
export function ActsAs({ url }: { url: string | null }) {
  if (!url) return null
  const who = webIdFor('auto', url)
  return <span class={cn('text-xs', who ? 'text-muted' : 'text-bad')}>{who ? `Logged in as ${shortId(who)}` : 'You are not logged in to this pod.'}</span>
}

/** A folder in one of the pods that somebody is logged in to: typed, or found by opening folders. */
export function FolderField({ id, title, hint, folder, onChange, avoid }: { id: string; title: string; hint?: string; folder: string; onChange: (url: string) => void; avoid?: string | null }) {
  const pods = ownPods()
  const at = tryExpand(folder)
  const pod = pods.filter((p) => at?.startsWith(p.url)).sort((x, y) => y.url.length - x.url.length)[0]
  const [list, setList] = useState<{ for: string; folders: string[] | null; error?: string } | null>(null)
  const open = at?.endsWith('/') && pod ? at : null
  const who = open && webIdFor('auto', open)
  useEffect(() => {
    if (!open) return
    let on = true
    const t = setTimeout(() => {
      podSpaceFor('auto').list(open).then(
        (l) => { if (on) setList({ for: open, folders: l && l.entries.filter((e) => e.container).map((e) => e.url).sort() }) },
        (e) => { if (on) setList({ for: open, folders: [], error: message(e) }) },
      )
    }, 200)
    return () => { on = false; clearTimeout(t) }
  }, [open, who])
  const shown = list?.for === open ? list : null
  const go = (url: string) => onChange(url)
  const up = open && open !== pod?.url ? parentOf(open) : null
  return (
    <div>
      <Field label={title} hint={hint}>
        <div class="flex flex-wrap gap-2">
          <Select aria-label={`Pod for: ${title}`} class="max-w-60" value={pod?.url ?? ''} onChange={(e) => go(value(e))}>
            {!pod && <option value="" disabled>Choose a pod</option>}
            {pods.map((p) => <option key={p.url} value={p.url}>{p.label}</option>)}
          </Select>
          <Input id={id} aria-label={title} mono class="min-w-60 flex-1" value={folder} placeholder="./notes/" onInput={(e) => onChange(value(e))} />
        </div>
      </Field>
      {open && (
        <div class="-mt-1 mb-3">
          <div class="flex items-center gap-2">
            <IconButton size="icon-sm" label="Up one folder" disabled={!up} onClick={() => up && go(up)}><ArrowUp size={14} /></IconButton>
            <ActsAs url={open} />
          </div>
          <ul aria-label={`Folders in ${label(open)}`} class="mt-1 max-h-36 overflow-auto border-y border-border py-1" aria-busy={!shown}>
            {!shown && <li class="flex h-7 items-center gap-2 px-2 text-muted"><Spinner />Loading…</li>}
            {shown?.error && <li class="px-2 py-1"><Failure>{shown.error}</Failure></li>}
            {shown && !shown.error && !shown.folders && <li class="px-2 py-1 text-muted">This folder does not exist yet. It will be created.</li>}
            {shown?.folders?.length === 0 && !shown.error && <li class="px-2 py-1 text-muted">No folders in here.</li>}
            {shown?.folders?.map((u) => (
              <li key={u}>
                <button type="button" disabled={!!avoid && !!overlap(avoid, u) && u.startsWith(avoid)} onClick={() => go(u)} class="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-base outline-none enabled:hover:bg-hover focus-visible:bg-accent-soft disabled:opacity-45">
                  <Folder size={15} class="shrink-0 fill-accent-soft text-accent" /><span class="truncate">{readable(u.slice(open.length).replace(/\/$/, ''))}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {at && !pod && <p class="-mt-1 mb-3"><ActsAs url={at} /></p>}
    </div>
  )
}

/** Label and value, one below the other. */
export const Facts = ({ children }: { children: ComponentChildren }) => <dl class="my-3 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1.5 text-base [&_dd]:min-w-0 [&_dt]:text-muted">{children}</dl>
export const Fact = ({ name, children, id }: { name: string; children: ComponentChildren; id?: string }) => <><dt>{name}</dt><dd data-fact={id}>{children}</dd></>
export const Address = ({ url }: { url: string }) => <span class="font-mono text-[12px] [overflow-wrap:anywhere]" title={url}>{label(url)}</span>

const SHOWN = 100
export interface Line { path: string; note?: string }
export function Paths({ title, items, open, tone }: { title: string; items: (Line | string)[]; open?: boolean; tone?: 'bad' }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const lines = items.map((i) => (typeof i === 'string' ? { path: i } as Line : i))
  return (
    <details class="my-2 text-base" open={open}>
      <summary class={cn('cursor-pointer py-0.5 font-medium', tone === 'bad' && 'text-bad')}>{title}</summary>
      <ul class="mt-1 max-h-56 overflow-auto border-l-2 border-border pl-3 select-text" tabIndex={0} aria-label={title}>
        {(all ? lines : lines.slice(0, SHOWN)).map((l) => <li key={l.path} class="py-0.5 [overflow-wrap:anywhere]">{what(l.path)}{l.note && <span class="text-muted">: {l.note}</span>}</li>)}
        {!all && lines.length > SHOWN && <li><Button size="sm" onClick={() => setAll(true)}>Show all {lines.length}</Button></li>}
      </ul>
    </details>
  )
}

export function Working({ text, done, total, path, onCancel, stopping }: { text: string; done: number; total: number; path?: string; onCancel: () => void; stopping?: boolean }) {
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : null
  return (
    <div class="my-4">
      <p class="flex items-center gap-2 text-base" aria-live="polite"><Spinner />{text}{done > 0 && (total ? ` ${Math.min(done, total)} of ${total}` : `, ${plural(done, 'item')} so far`)}</p>
      <div role="progressbar" aria-label={text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} class="mt-2 h-1.5 overflow-hidden rounded-full bg-border"><div class="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct ?? 0}%` }} /></div>
      <p class="mt-1.5 h-5 truncate font-mono text-xs text-muted">{path ? what(path) : ''}</p>
      <Actions><Button disabled={stopping} onClick={onCancel}>{stopping ? 'Stopping…' : 'Cancel'}</Button></Actions>
    </div>
  )
}

export const Actions = ({ children }: { children: ComponentChildren }) => <div class="mt-4 flex flex-wrap items-center gap-2">{children}</div>

/** A question before something that cannot be taken back. Cancel has the focus. */
export function Confirm({ id, title, yes, danger, onYes, onNo, children }: { id: string; title: string; yes: string; danger?: boolean; onYes: () => void; onNo: () => void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current?.querySelector('button')?.focus() }, [])
  return (
    <Dialog id={id} title={title} onClose={onNo}>
      <div class="text-base">{children}</div>
      <div ref={box} class="mt-4 flex justify-end gap-2">
        <Button onClick={onNo}>Cancel</Button>
        <Button data-yes={id} variant="primary" class={danger ? '!border-bad !bg-bad !text-white' : ''} onClick={onYes}>{yes}</Button>
      </div>
    </Dialog>
  )
}

export const sizeText = (s: Sizes) => (s.bytes ? `${s.unknown ? 'at least ' : ''}${bytesText(s.bytes)}` : '')
