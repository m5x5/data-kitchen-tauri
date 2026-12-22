/** The row of menus and quick buttons under the toolbar, drawn from the RDF menus. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { ChevronDown, ExternalLink, Menu as MenuIcon, SlidersHorizontal, TriangleAlert } from 'lucide-preact'
import { useStore } from '../../store'
import { openPage } from '../../ui/App'
import { Button, cn, IconButton } from '../../ui/kit'
import { EntryIcon } from './icons'
import type { Item } from './model'
import { deadLink, runEntry, targetOf } from './run'
import { BAR, MORE, plugins, TABS, usePlugins } from './state'

interface Open { id: string; anchor: DOMRect; items: Item[]; label: string; right: boolean }

/** Menus are read once per change, not on every redraw. */
let memo: { version: number; tabs: Item[]; bar: Item[]; more: Item[] } | null = null
export function menus() {
  const m = plugins.model
  if (!m) return { tabs: [], bar: [], more: [] }
  if (memo?.version !== plugins.version) memo = { version: plugins.version, tabs: m.items(TABS), bar: m.items(BAR), more: m.items(MORE) }
  return memo
}

export function PluginBar() {
  const p = usePlugins()
  useStore() // the appearance and features change what entries do
  const [open, setOpen] = useState<Open | null>(null)
  if (!p.model || !p.prefs.bar) return null
  const { tabs, bar, more } = menus()

  const toggle = (id: string, label: string, items: Item[], right = false) => (e: MouseEvent | KeyboardEvent) => {
    const anchor = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setOpen(open?.id === id ? null : { id, label, items, anchor, right })
  }
  const run = (i: Item, e?: { altKey: boolean }) => { setOpen(null); runEntry(i, !!e?.altKey) }
  // With a menu open, the pointer switches between menus, as in a menu bar.
  const hover = (id: string, label: string, items: Item[], right = false) => (e: MouseEvent) => { if (open && open.id !== id) toggle(id, label, items, right)(e) }

  return (
    <nav class="dk-plugin-bar flex h-8.5 items-center gap-2 border-b border-border bg-chrome-2 px-2" aria-label="Menus">
      <div class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((t) => (t.kind === 'menu' ? (
          <Button
            key={t.key} variant="ghost" size="sm" data-menu-button={t.label} aria-haspopup="menu" aria-expanded={open?.id === t.key}
            class={open?.id === t.key ? 'bg-active' : undefined}
            onClick={toggle(t.key, t.label, t.children ?? [])} onMouseEnter={hover(t.key, t.label, t.children ?? [])}
            onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); toggle(t.key, t.label, t.children ?? [])(e) } }}
          >{t.label}<ChevronDown size={12} class="text-muted" /></Button>
        ) : (
          <Button key={t.key} variant="ghost" size="sm" title={hint(t)} class={targetOf(t).do === 'none' ? 'opacity-50' : undefined} onClick={(e) => run(t, e)}><EntryIcon entry={t} size={14} />{t.label}</Button>
        )))}
        {!tabs.length && <span class="px-2 text-sm text-muted">No menus yet</span>}
      </div>
      <div class="flex shrink-0 items-center gap-0.5" role="toolbar" aria-label="Quick buttons">
        {bar.map((b) => (
          <IconButton key={b.key} label={b.label} size="icon-sm" title={`${b.label}\n${hint(b)}`} class={cn('dk-quick', targetOf(b).do === 'none' && 'opacity-40')}
            onClick={b.kind === 'menu' ? toggle(b.key, b.label, b.children ?? [], true) : (e) => run(b, e)}><EntryIcon entry={b} size={17} /></IconButton>
        ))}
        <span class="mx-1 h-4 w-px bg-border" aria-hidden="true" />
        <IconButton label="More" size="icon-sm" aria-haspopup="menu" aria-expanded={open?.id === 'more'} class={cn('dk-more', open?.id === 'more' && 'bg-active')}
          onClick={toggle('more', 'More', more, true)} onMouseEnter={hover('more', 'More', more, true)}><MenuIcon size={16} /></IconButton>
      </div>
      {open && <Dropdown key={open.id} open={open} onRun={run} onClose={() => setOpen(null)} />}
    </nav>
  )
}

function hint(i: Item): string {
  const t = targetOf(i)
  if (t.do === 'none') return t.reason
  return [i.description, deadLink(i), t.do === 'web' ? `${new URL(t.url).host} (⌥-click opens it in the browser)` : null].filter(Boolean).join('\n')
}

function Dropdown({ open, onRun, onClose }: { open: Open; onRun: (i: Item, e?: { altKey: boolean }) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(open.right ? open.anchor.right - 260 : open.anchor.left)
  useLayoutEffect(() => {
    const w = box.current?.offsetWidth ?? 260
    setLeft(Math.max(8, Math.min(open.right ? open.anchor.right - w : open.anchor.left, window.innerWidth - w - 8)))
  }, [])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const down = (e: MouseEvent) => { if (!(e.target as Element).closest('.dk-plugin-bar')) onClose() }
    document.addEventListener('mousedown', down)
    window.addEventListener('blur', onClose)
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('blur', onClose); if (box.current?.contains(document.activeElement)) before?.focus() }
  }, [])
  const keys: JSX.KeyboardEventHandler<HTMLDivElement> = (e) => {
    const items = [...box.current!.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
    if (to !== null) { e.preventDefault(); items[(to + items.length) % items.length]?.focus() }
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }
  return (
    <div
      ref={box} role="menu" aria-label={open.label} onKeyDown={keys}
      class="dk-popover fixed z-50 w-65 overflow-auto rounded-xl border border-border bg-bg p-1.5 shadow-pop"
      style={{ left: `${left}px`, top: `${open.anchor.bottom + 4}px`, maxHeight: `calc(100vh - ${Math.round(open.anchor.bottom) + 20}px)` }}
    >
      <Entries items={open.items} onRun={onRun} />
      {!open.items.length && (
        <div class="px-2 py-1.5 text-sm text-muted">
          <p>This menu is empty.</p>
          <Button size="sm" class="mt-1.5" onClick={() => { onClose(); openPage('kitchen:customize') }}><SlidersHorizontal size={13} />Customize…</Button>
        </div>
      )}
    </div>
  )
}

function Entries({ items, onRun }: { items: Item[]; onRun: (i: Item, e?: { altKey: boolean }) => void }) {
  return (
    <>
      {items.map((i) => {
        if (i.kind === 'menu') {
          return (
            <div key={i.key} role="group" aria-label={i.label} class="mt-1 border-t border-border pt-1 first:mt-0 first:border-0 first:pt-0">
              <p class="px-2 py-1 text-xs font-medium text-muted">{i.label}</p>
              <Entries items={i.children ?? []} onRun={onRun} />
            </div>
          )
        }
        const t = targetOf(i)
        const off = t.do === 'none'
        const dead = deadLink(i)
        return (
          <button
            key={i.key} type="button" role="menuitem" aria-disabled={off} title={hint(i)} data-entry={i.label}
            class={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-base outline-none hover:bg-hover focus-visible:bg-hover', off && 'opacity-55')}
            onClick={(e) => onRun(i, e)}
          >
            <EntryIcon entry={i} size={17} />
            <span class="min-w-0 flex-1 truncate">{i.label}</span>
            {off ? <span class="shrink-0 text-xs text-muted">Unavailable</span>
              : dead ? <TriangleAlert size={13} class="shrink-0 text-warn" aria-label="Does not answer" />
              : t.do === 'web' ? <ExternalLink size={12} class="shrink-0 text-muted" aria-label="Opens a web page" /> : null}
          </button>
        )
      })}
    </>
  )
}
