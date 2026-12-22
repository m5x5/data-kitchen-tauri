/** Building blocks of the media pages, on top of ui/kit.tsx. */
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ExternalLink, ListPlus, Pause, Play, Search, Star, X } from 'lucide-preact'
import { backend } from '../../backend'
import { store } from '../../store'
import { Button, ErrorText, IconButton, Input, LinkButton, Spinner, cn } from '../../ui/kit'
import { updateDoc, useDoc } from './doc'
import { PRIVATE_IMG } from './net'
import { toggleFavourite, type Favourite, type FavouriteGroup } from './model'
import { Slots } from './slots'
import { usePlayer } from './usePlayer'
import { formatTime, type Track } from './types'

const ring = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

/** A page that fills the tab: a header, then content that scrolls inside. */
export function FullPage({ header, children, id }: { header: ComponentChildren; children: ComponentChildren; id?: string }) {
  return (
    <div id={id} class="absolute inset-0 flex flex-col overflow-hidden text-base">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-5 py-3">{header}</header>
      {children}
    </div>
  )
}
export function FullTitle({ icon, children }: { icon: ComponentChildren; children: ComponentChildren }) {
  return <h1 class="mr-1 flex items-center gap-2 text-[17px] font-semibold tracking-tight [&>svg]:text-accent">{icon}{children}</h1>
}

/** Which service a page talks to, in plain words. */
export function ServiceNote({ children, class: c }: { children: ComponentChildren; class?: string }) {
  return <p class={cn('text-xs text-muted', c)}>{children}</p>
}

/** Opens in the system browser. */
export function OutLink({ href, children, class: c }: { href: string; children: ComponentChildren; class?: string }) {
  return (
    <LinkButton class={cn('inline-flex items-center gap-1 text-sm', c)} title={href} onClick={() => void backend.openExternal(href).catch((e) => store.toast('error', String(e)))}>
      {children}<ExternalLink size={12} aria-hidden="true" />
    </LinkButton>
  )
}

const covers = new Slots(4)

/** Picture without cookies or referrer, loaded when it comes into view; an icon if there is none or it does not load. */
export function Cover({ src, size, icon, class: c }: { src?: string; size: number; icon: ComponentChildren; class?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const done = useRef<() => void>()
  const [st, set] = useState<{ src?: string; bad?: boolean }>({})
  useEffect(() => {
    if (!src) return
    const io = new IntersectionObserver((seen) => {
      if (!seen.some((x) => x.isIntersecting)) return
      io.disconnect()
      done.current = covers.take(() => set({ src }))
    })
    io.observe(box.current!)
    return () => {
      io.disconnect()
      // Stop a download nobody will see.
      const img = box.current?.querySelector('img')
      if (img && !img.complete) img.removeAttribute('src')
      done.current?.()
      done.current = undefined
    }
  }, [src])
  return (
    <span ref={box} class={cn('grid shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-chrome text-muted', c)} style={{ width: size, height: size }}>
      {src && st.src === src && !st.bad
        ? <img src={src} alt="" width={size} height={size} decoding="async" {...PRIVATE_IMG} class="size-full object-cover" onLoad={() => done.current?.()} onError={() => { done.current?.(); set({ src, bad: true }) }} />
        : icon}
    </span>
  )
}

export interface ListRow { id: string; label: string; sub?: string; count?: number; image?: string; title?: string }

/** One column of a browser. Arrow keys move, Return selects. */
export function ListPane(props: {
  label: string
  rows: ListRow[]
  selected?: string | null
  onSelect: (id: string) => void
  class?: string
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  empty?: ComponentChildren
  footer?: ComponentChildren
  actions?: ComponentChildren
}) {
  const box = useRef<HTMLDivElement>(null)
  const move = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -1e9, End: 1e9 }[e.key]
    if (!step) return
    e.preventDefault()
    const all = Array.from(box.current!.querySelectorAll<HTMLElement>('[role=option]'))
    const at = all.indexOf(document.activeElement as HTMLElement)
    all[Math.max(0, Math.min(all.length - 1, at + step))]?.focus()
  }
  const focusable = props.rows.some((r) => r.id === props.selected) ? props.selected : props.rows[0]?.id
  return (
    <section class={cn('flex min-h-0 min-w-0 flex-col border-r border-border', props.class)} aria-label={props.label}>
      <h2 class="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-chrome-2 px-3 text-xs font-medium text-muted">
        <span class="flex-1 truncate">{props.label}</span>{props.loading && <Spinner size={12} />}{props.actions}
      </h2>
      <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
        {props.error && <div class="flex flex-col items-start gap-2 p-2"><ErrorText>{props.error}</ErrorText>{props.onRetry && <Button size="sm" onClick={props.onRetry}>Try again</Button>}</div>}
        {!props.error && !props.loading && !props.rows.length && <p class="p-2 text-sm text-muted">{props.empty ?? 'Nothing here.'}</p>}
        <div ref={box} role="listbox" aria-label={props.label} onKeyDown={move}>
          {props.rows.map((r) => (
            <button
              key={r.id} type="button" role="option" data-id={r.id} aria-selected={r.id === props.selected} tabIndex={r.id === focusable ? 0 : -1} title={r.title ?? r.label}
              class={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.25 text-left', ring, r.id === props.selected ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-hover')}
              onClick={() => props.onSelect(r.id)}
            >
              {r.image !== undefined && <Cover src={r.image} size={30} icon={null} />}
              <span class="min-w-0 flex-1">
                <span class="block truncate">{r.label}</span>
                {r.sub && <span class="block truncate text-xs font-normal text-muted">{r.sub}</span>}
              </span>
              {r.count !== undefined && <span class="text-xs font-normal text-muted tabular-nums">{r.count}</span>}
            </button>
          ))}
        </div>
        {props.footer}
      </div>
    </section>
  )
}

export function SearchBox(props: { placeholder: string; value: string; onSubmit: (text: string) => void; live?: boolean; class?: string }) {
  const [text, setText] = useState(props.value)
  useEffect(() => setText(props.value), [props.value])
  return (
    <form role="search" class={cn('relative flex items-center', props.class)} onSubmit={(e) => { e.preventDefault(); props.onSubmit(text) }}>
      <Search size={14} class="pointer-events-none absolute left-2.5 text-muted" />
      <Input
        class="w-full pr-7 pl-8" type="text" aria-label={props.placeholder} placeholder={props.placeholder} value={text}
        onInput={(e) => { const v = (e.target as HTMLInputElement).value; setText(v); if (props.live) props.onSubmit(v) }}
        onKeyDown={(e) => { if (e.key === 'Escape' && text) { e.stopPropagation(); setText(''); props.onSubmit('') } }}
      />
      {text && <button type="button" aria-label="Clear the search" class={cn('absolute right-1.5 grid size-5 place-items-center rounded text-muted hover:text-fg', ring)} onClick={() => { setText(''); props.onSubmit('') }}><X size={13} /></button>}
    </form>
  )
}

/** ☆ / ★. Kept on this Mac only. */
export function StarButton({ fav, size = 15 }: { fav: Omit<Favourite, 'added'>; size?: number }) {
  const doc = useDoc()
  const on = !!doc?.favourites.some((f) => f.key === fav.key)
  return (
    <IconButton
      label={on ? 'Remove from favourites' : 'Add to favourites'} title={on ? 'Remove from favourites' : 'Add to favourites (kept on this Mac)'} aria-pressed={on} size="icon-sm"
      class={on ? 'text-accent!' : 'text-muted'} disabled={!doc}
      onClick={(e) => { e.stopPropagation(); updateDoc((d) => ({ favourites: toggleFavourite(d.favourites, fav) })) }}
    ><Star size={size} fill={on ? 'currentColor' : 'none'} /></IconButton>
  )
}

export function FavouritesNote() {
  return <ServiceNote>Favourites are saved on this Mac only. The original Data Kitchen also has a shared list, “Community Favorites”; this app neither reads nor writes it.</ServiceNote>
}

export const trackFavourite = (t: Track, group: FavouriteGroup): Omit<Favourite, 'added'> => ({
  key: t.key, group, type: 'track', title: t.title, subtitle: [t.artist, t.album].filter(Boolean).join(' · '), image: t.image ?? '', track: t,
})

export function TrackList({ tracks, group, showAlbum }: { tracks: Track[]; group: FavouriteGroup; showAlbum?: boolean }) {
  const p = usePlayer(true)
  return (
    <ol class="dk-tracks divide-y divide-border">
      {tracks.map((t, i) => {
        const cur = p.isCurrent(t.key)
        const sub = [t.artist, showAlbum ? t.album : ''].filter(Boolean).join(' · ')
        return (
          <li key={t.key} class="group flex items-center gap-1 pr-1 hover:bg-hover">
            <button
              type="button" aria-current={cur ? 'true' : undefined} aria-label={`${cur && p.state === 'playing' ? 'Pause' : 'Play'} ${t.title}`}
              class={cn('dk-track flex min-w-0 flex-1 items-center gap-3 px-2 py-1.75 text-left', ring)}
              onClick={() => (cur ? p.toggle() : p.playAll(tracks, i))}
            >
              <span class="grid w-6 shrink-0 place-items-center text-sm text-muted tabular-nums">
                {cur ? (p.state === 'loading' ? <Spinner size={13} /> : p.state === 'playing' ? <Pause size={14} class="text-accent" /> : <Play size={14} class="text-accent" />) : <><span class="group-hover:hidden">{i + 1}</span><Play size={14} class="hidden group-hover:block" /></>}
              </span>
              <span class="min-w-0 flex-1">
                <span class={cn('block truncate', cur && 'font-medium text-accent')}>{t.title}</span>
                {sub && <span class="block truncate text-xs text-muted">{sub}</span>}
              </span>
              <span class="text-sm text-muted tabular-nums">{formatTime(t.duration)}</span>
            </button>
            <IconButton label={`Add ${t.title} to the queue`} title="Add to the queue" size="icon-sm" class="text-muted" onClick={() => { const n = p.enqueue([t]); store.toast('info', n ? `“${t.title}” added to the queue` : 'Already in the queue', 2500) }}><ListPlus size={15} /></IconButton>
            <StarButton fav={trackFavourite(t, group)} />
          </li>
        )
      })}
    </ol>
  )
}

/** Load something when `key` changes; stale answers are dropped, requests cancelled. */
export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): { data: T | null; error: string | null; loading: boolean; retry: () => void } {
  const [st, set] = useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null })
  const [n, setN] = useState(0)
  useEffect(() => {
    if (key === null) return
    const ac = new AbortController()
    set({ key: null, data: null, error: null })
    load(ac.signal).then(
      (data) => { if (!ac.signal.aborted) set({ key, data, error: null }) },
      (e) => { if (!ac.signal.aborted) set({ key, data: null, error: String((e as Error)?.message ?? e) }) },
    )
    return () => ac.abort()
  }, [key, n])
  const fresh = key !== null && st.key === key
  return { data: fresh ? st.data : null, error: fresh ? st.error : null, loading: key !== null && !fresh, retry: () => setN((x) => x + 1) }
}
