/** The Customize page: the plugin catalog on the left, the menus on the right. */
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { ComponentChildren, JSX } from 'preact'
import {
  ArrowDown, ArrowUp, ArrowUpRight, ChevronRight, CircleAlert, FolderPlus, Globe, GripVertical, Pencil, Plus, Redo2, RotateCcw, Search, Settings, SlidersHorizontal,
  TriangleAlert, Undo2, X,
} from 'lucide-preact'
import { useStore } from '../../store'
import { openPage } from '../../ui/App'
import { Badge, Banner, Button, cn, Dialog, IconButton, Input, Muted, PageTitle, Spinner, Switch } from '../../ui/kit'
import { AddDialog, EditDialog, StorageDialog } from './dialogs'
import { applyDrop, startDrag, type Drop, type Payload } from './drag'
import { EntryIcon } from './icons'
import { shippedEntries } from './files-catalog'
import type { Entry, Item } from './model'
import { menus } from './PluginBar'
import { deadLink, runEntry, targetOf } from './run'
import { FORMS } from './settings'
import { AVAILABLE, BAR, MORE, PLACES, plugins, TABS, usePlugins } from './state'

const OTHER = 'Other'
const selectBox = 'h-6 max-w-32 rounded-md border border-border bg-bg px-1 text-sm text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-45'

interface MenuOption { iri: string; label: string }
/** Every menu an entry can be put in, nested ones with their path. */
function menuOptions(tabs: Item[], bar: Item[], more: Item[]): MenuOption[] {
  const out: MenuOption[] = []
  const walk = (items: Item[], path: string) => {
    for (const i of items) if (i.kind === 'menu') { out.push({ iri: i.iri, label: path + i.label }); walk(i.children ?? [], `${path}${i.label} › `) }
  }
  walk(tabs, '')
  out.push({ iri: TABS, label: 'Menu row (no menu)' }, { iri: BAR, label: 'Quick buttons' })
  walk(bar, 'Quick buttons › ')
  out.push({ iri: MORE, label: 'Hamburger menu' })
  walk(more, 'Hamburger menu › ')
  return out
}

export function CustomizePage() {
  const p = usePlugins()
  useStore()
  const [said, say] = useState('')
  const [drop, setDrop] = useState<Drop | null>(null)
  const [selected, select] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'edit'; iri: string } | { kind: 'defaults' } | { kind: 'storage' } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const focusNext = useRef<{ key: string; done?: number } | null>(null)
  const refocus = (key: string | null) => { focusNext.current = key ? { key } : null }

  // Keep the keyboard on an entry that moved. Moving a row in the DOM takes the focus away, and an
  // edit draws the page more than once (shown, saving, saved), so this holds until things settle.
  useLayoutEffect(() => {
    const f = focusNext.current
    if (!f) return
    if (f.done && Date.now() - f.done > 1500) { focusNext.current = null; return }
    if (f.done && document.activeElement && document.activeElement !== document.body) return
    const el = document.querySelector<HTMLElement>(`[data-row="item"][data-key="${CSS.escape(f.key)}"]`)
    if (el) { el.focus(); f.done ??= Date.now() }
  })

  if (!p.model) return <div class="grid h-40 place-items-center"><Spinner size={20} /></div>
  const m = p.model
  const { tabs, bar, more } = menus()
  const options = menuOptions(tabs, bar, more)
  const nameOf = (iri: string) => options.find((o) => o.iri === iri)?.label ?? m.entry(iri).label

  const edit = <T,>(label: string, change: (x: typeof m) => T, done?: (v: T) => string | void): T | null => {
    const r = plugins.edit(label, change)
    if (!r.ok) { setError(r.error); say(r.error); return null }
    setError(null)
    say(done?.(r.value) || label)
    return r.value
  }
  const expand = (iri: string, on = true) => setOpen((s) => { const n = new Set(s); if (on) n.add(iri); else n.delete(iri); return n })
  const place = (payload: Payload, d: Drop) => {
    edit(`${payload.from === 'catalog' ? 'Add' : 'Move'} “${payload.label}”`, (x) => applyDrop(x, payload, d), (key) => {
      expand(d.menu)
      select(key)
      refocus(key)
      return `“${payload.label}” is now in “${nameOf(d.menu)}”`
    })
  }
  const undo = () => { const l = p.undo(); say(l ? `Undone: ${l}` : 'Nothing to undo') }
  const redo = () => { const l = p.redo(); say(l ? `Done again: ${l}` : 'Nothing to redo') }
  const pageKeys: JSX.KeyboardEventHandler<HTMLDivElement> = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || (e.target as Element).closest('input,textarea')) return
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  }
  const drag = (e: PointerEvent, payload: Payload) => { if (p.canEdit) startDrag(e, payload, setDrop, (d) => place(payload, d)) }

  const tree: TreeProps = {
    drop, selected, renaming, options, open, canEdit: p.canEdit,
    onExpand: expand,
    onSelect: select,
    onDrag: drag,
    onRename: (i, label) => {
      setRenaming(null)
      refocus(i.key)
      if (label && label !== i.label) edit(`Rename “${i.label}”`, (x) => x.rename(i.iri, label), () => `Renamed to “${label}”`)
    },
    startRename: setRenaming,
    onRemove: (i, next) => { edit(`Remove “${i.label}”`, (x) => x.removeItem(i.menu, i.key), () => `“${i.label}” removed. Undo with Command Z.`); select(next); refocus(next) },
    onMove: (i, to, index) => {
      const v = edit(`Move “${i.label}”`, (x) => x.move(i.menu, i.key, to, index), () => `“${i.label}” is now number ${index === Infinity ? 'last' : index + 1} in “${nameOf(to)}”`)
      if (v) { expand(to); select(v); refocus(v) }
    },
    onEdit: (i) => setDialog({ kind: 'edit', iri: m.canonical(i.iri) }),
  }

  return (
    <div class="dk-customize mx-auto max-w-300 pb-10 text-[14px]/[1.5]" onKeyDown={pageKeys}>
      {p.error && (
        <Banner tone="warn" icon={<CircleAlert size={16} />} actions={<>
          <Button size="sm" onClick={() => void p.reload()}>Try again</Button>
          {p.prefs.folder ? <Button size="sm" onClick={() => setDialog({ kind: 'storage' })}>Storage…</Button>
            : <Button size="sm" onClick={() => void p.startOver()}>Start with the defaults</Button>}
        </>}>
          Your own menus could not be loaded, so they cannot be changed now. {p.error}
        </Banner>
      )}
      <header class="mt-5 mb-4 flex flex-wrap items-end gap-3 px-5">
        <div class="min-w-60 flex-1">
          <PageTitle><SlidersHorizontal size={22} class="text-accent" />Customize</PageTitle>
          <Muted>Drag plugins from the catalog into the menus, or choose a place with “Add to…”.</Muted>
        </div>
        <div class="flex items-center gap-1.5">
          <IconButton label={p.undoLabel ? `Undo: ${p.undoLabel}` : 'Undo'} id="dk-undo" disabled={!p.undoLabel} onClick={undo}><Undo2 size={16} /></IconButton>
          <IconButton label={p.redoLabel ? `Redo: ${p.redoLabel}` : 'Redo'} disabled={!p.redoLabel} onClick={redo}><Redo2 size={16} /></IconButton>
          <Button disabled={!p.canEdit} onClick={() => setDialog({ kind: 'defaults' })}><RotateCcw size={14} />Restore defaults</Button>
          <Button onClick={() => setDialog({ kind: 'storage' })}>Options</Button>
        </div>
      </header>
      <p class="sr-only" role="status" aria-live="polite">{said}</p>
      {error && <div class="mx-5 mb-3 flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-base text-bad" role="alert"><CircleAlert size={15} /><span class="flex-1">{error}</span><IconButton label="Dismiss" size="icon-sm" onClick={() => setError(null)}><X size={14} /></IconButton></div>}

      <div class="grid grid-cols-1 gap-5 px-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Catalog
          options={options} canEdit={p.canEdit} onDrag={drag}
          onAddTo={(e, menu) => place({ from: 'catalog', iri: e.iri, label: e.label }, { menu, index: Infinity, into: true })}
          onEdit={(e) => setDialog({ kind: 'edit', iri: e.iri })} onNew={() => setDialog({ kind: 'add' })}
        />
        <div class="flex min-w-0 flex-col gap-4">
          {PLACES.map((pl) => {
            const items = pl.iri === TABS ? tabs : pl.iri === BAR ? bar : more
            return (
              <Panel key={pl.iri} title={pl.title} hint={pl.hint} actions={pl.iri !== BAR && (
                <Button size="sm" disabled={!p.canEdit} onClick={() => {
                  const iri = edit('Add a menu', (x) => x.addMenu(pl.iri, 'New menu'), () => 'New menu added. Type its name.')
                  const at = iri && plugins.model!.items(pl.iri).find((i) => i.iri === iri)
                  if (at) { select(at.key); setRenaming(at.key) }
                }}><FolderPlus size={13} />New menu</Button>
              )}>
                <Tree {...tree} menu={pl.iri} items={items} label={pl.title} root />
              </Panel>
            )
          })}
          <p class="px-1 text-sm text-muted">
            Keyboard: <Key>↑</Key> <Key>↓</Key> choose, <Key>→</Key> open a menu, <Key>⌥↑</Key> <Key>⌥↓</Key> move, <Key>⌥→</Key> into the menu above, <Key>⌥←</Key> out of the menu, <Key>F2</Key> rename, <Key>⌫</Key> remove, <Key>⌘Z</Key> undo.
          </p>
        </div>
      </div>

      {dialog?.kind === 'add' && <AddDialog onClose={() => setDialog(null)} onAdded={(e) => { setDialog(null); say(`“${e.label}” is in the catalog now`) }} />}
      {dialog?.kind === 'edit' && <EditDialog iri={dialog.iri} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'storage' && <StorageDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'defaults' && <DefaultsDialog onClose={() => setDialog(null)} onDone={(e) => { setDialog(null); if (e) setError(e); else say('Defaults restored') }} />}
    </div>
  )
}

const Key = ({ children }: { children: ComponentChildren }) => <kbd class="rounded border border-border bg-chrome px-1 font-sans text-xs text-fg">{children}</kbd>

function Panel({ title, hint, actions, children }: { title: string; hint: string; actions?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="rounded-xl border border-border bg-chrome-2">
      <header class="flex items-center gap-2 px-3.5 pt-2.5 pb-1.5">
        <h2 class="text-[14px] font-semibold">{title}</h2>
        <span class="min-w-0 flex-1 truncate text-sm text-muted">{hint}</span>
        {actions}
      </header>
      {children}
    </section>
  )
}

// ---------- menus ----------
interface TreeProps {
  drop: Drop | null
  selected: string | null
  renaming: string | null
  options: MenuOption[]
  /** Menus whose entries are shown. */
  open: ReadonlySet<string>
  canEdit: boolean
  onExpand: (iri: string, on: boolean) => void
  onSelect: (key: string | null) => void
  onDrag: (e: PointerEvent, p: Payload) => void
  startRename: (key: string | null) => void
  onRename: (i: Item, label: string | null) => void
  onRemove: (i: Item, next: string | null) => void
  onMove: (i: Item, to: string, index: number) => void
  onEdit: (i: Item) => void
}

/** Up and down over the visible rows of a list. Returns true if the key was used. */
function walkRows(e: KeyboardEvent, list: HTMLElement): boolean {
  if (e.altKey || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return false
  const rows = [...list.querySelectorAll<HTMLElement>('[data-row]')]
  const at = rows.indexOf((e.target as Element).closest<HTMLElement>('[data-row]')!)
  const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : rows.length - 1
  if (!rows[to]) return true
  rows[to].focus()
  return true
}

function Tree(props: TreeProps & { menu: string; items: Item[]; label: string; root?: boolean; parent?: { item: Item; index: number } }) {
  const { menu, items, label, root, parent, drop, selected, renaming, options, open, canEdit } = props
  const into = drop?.into && drop.menu === menu
  const keys = (i: Item, n: number) => (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (target.closest('input,select,button')) return
    const list = target.closest<HTMLElement>('[data-tree]')!
    if (walkRows(e, list)) { e.preventDefault(); return }
    const used = () => { e.preventDefault(); e.stopPropagation() }
    if (!e.altKey && e.key === 'ArrowRight' && i.kind === 'menu') { used(); props.onExpand(i.iri, true); return }
    if (!e.altKey && e.key === 'ArrowLeft') {
      used()
      if (i.kind === 'menu' && open.has(i.iri)) props.onExpand(i.iri, false)
      else if (parent) document.querySelector<HTMLElement>(`[data-row="item"][data-key="${CSS.escape(parent.item.key)}"]`)?.focus()
      return
    }
    if (!canEdit) return
    if (e.altKey && e.key === 'ArrowUp') { used(); if (n > 0) props.onMove(i, menu, n - 1) }
    else if (e.altKey && e.key === 'ArrowDown') { used(); if (n < items.length - 1) props.onMove(i, menu, n + 1) }
    else if (e.altKey && e.key === 'ArrowRight') { used(); const above = items.slice(0, n).reverse().find((x) => x.kind === 'menu'); if (above) props.onMove(i, above.iri, Infinity) }
    else if (e.altKey && e.key === 'ArrowLeft') { used(); if (parent) props.onMove(i, parent.item.menu, parent.index + 1) }
    else if (e.key === 'Delete' || e.key === 'Backspace') { used(); props.onRemove(i, items[n + 1]?.key ?? items[n - 1]?.key ?? parent?.item.key ?? null) }
    else if (e.key === 'F2' || e.key === 'Enter') { used(); props.startRename(i.key) }
  }
  return (
    <ul role={root ? 'tree' : 'group'} aria-label={label} data-tree={root ? '' : undefined} data-zone={menu} data-size={items.length} class={cn('flex flex-col', root ? 'px-1.5 pb-2' : 'ml-4 border-l border-border pl-1.5')}>
      {items.map((i, n) => {
        const t = targetOf(i)
        const bad = t.do === 'none' ? t.reason : deadLink(i)
        const on = selected === i.key
        const before = drop && !drop.into && drop.menu === menu && drop.index === n
        const after = drop && !drop.into && drop.menu === menu && n === items.length - 1 && drop.index === items.length
        return (
          <li key={i.key} role="none">
            <div
              role="treeitem" aria-selected={on} aria-expanded={i.kind === 'menu' ? open.has(i.iri) : undefined} aria-label={bad ? `${i.label}. ${bad}` : i.label}
              data-row="item" data-key={i.key} data-label={i.label} data-menu={menu} data-index={n} data-submenu={i.kind === 'menu' ? i.iri : undefined} data-size={i.children?.length ?? 0}
              tabIndex={on || (!selected && root && n === 0) ? 0 : -1}
              onFocus={() => props.onSelect(i.key)} onKeyDown={keys(i, n)}
              onDblClick={() => canEdit && props.startRename(i.key)}
              onPointerDown={(e) => props.onDrag(e, { from: 'menu', menu, key: i.key, index: n, label: i.label })}
              class={cn(
                'group flex min-h-8 cursor-grab items-center gap-2 rounded-md px-1.5 text-base outline-none select-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
                on && 'bg-active',
                drop?.into && drop.menu === i.iri && 'bg-accent-soft ring-2 ring-accent',
                before && 'shadow-[inset_0_2px_0_var(--dk-accent)]', after && 'shadow-[inset_0_-2px_0_var(--dk-accent)]',
              )}
            >
              <GripVertical size={13} class="shrink-0 text-muted opacity-50" aria-hidden="true" />
              {i.kind === 'menu' ? (
                <button type="button" tabIndex={-1} aria-label={open.has(i.iri) ? `Close ${i.label}` : `Open ${i.label}`} class="grid size-5 shrink-0 place-items-center rounded hover:bg-active" onClick={() => props.onExpand(i.iri, !open.has(i.iri))}>
                  <ChevronRight size={14} class={cn('text-muted transition-transform', open.has(i.iri) && 'rotate-90')} />
                </button>
              ) : <EntryIcon entry={i} size={16} class="mx-0.5" />}
              {renaming === i.key ? <Rename value={i.label} onDone={(v) => props.onRename(i, v)} /> : (
                <span class={cn('min-w-0 flex-1 truncate', i.kind === 'menu' && 'font-medium')}>{i.label}{i.kind === 'menu' && <span class="ml-1.5 text-sm font-normal text-muted">{i.children?.length ?? 0}</span>}</span>
              )}
              {bad && renaming !== i.key && <span title={bad} class="flex shrink-0 text-warn"><TriangleAlert size={13} /></span>}
              {on && canEdit && renaming !== i.key && (
                <span class="flex shrink-0 items-center gap-0.5">
                  <IconButton size="icon-sm" label={`Move ${i.label} up`} disabled={n === 0} onClick={() => props.onMove(i, menu, n - 1)}><ArrowUp size={13} /></IconButton>
                  <IconButton size="icon-sm" label={`Move ${i.label} down`} disabled={n === items.length - 1} onClick={() => props.onMove(i, menu, n + 1)}><ArrowDown size={13} /></IconButton>
                  <select class={cn(selectBox, 'w-20')} aria-label={`Move ${i.label} to`} value="" onChange={(e) => { const v = (e.target as HTMLSelectElement).value; (e.target as HTMLSelectElement).value = ''; if (v) props.onMove(i, v, Infinity) }}>
                    <option value="">Move to…</option>
                    {options.filter((o) => o.iri !== menu && o.iri !== i.iri).map((o) => <option key={o.iri} value={o.iri}>{o.label}</option>)}
                  </select>
                  <IconButton size="icon-sm" label={i.kind === 'menu' ? `Rename ${i.label}` : `Edit ${i.label}`} onClick={() => (i.kind === 'menu' ? props.startRename(i.key) : props.onEdit(i))}><Pencil size={13} /></IconButton>
                  <IconButton size="icon-sm" variant="danger" label={`Remove ${i.label}`} onClick={() => props.onRemove(i, items[n + 1]?.key ?? items[n - 1]?.key ?? null)}><X size={14} /></IconButton>
                </span>
              )}
            </div>
            {i.kind === 'menu' && open.has(i.iri) && <Tree {...props} root={false} menu={i.iri} items={i.children ?? []} label={i.label} parent={{ item: i, index: n }} />}
          </li>
        )
      })}
      {!items.length && <li role="none" class={cn('rounded-md px-2 py-1.5 text-sm text-muted', into && 'bg-accent-soft text-accent')}>Empty. Drop a plugin here.</li>}
    </ul>
  )
}

function Rename({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const [text, setText] = useState(value)
  const done = useRef(false)
  const finish = (v: string | null) => { if (!done.current) { done.current = true; onDone(v) } }
  return (
    <input
      class="h-6.5 min-w-0 flex-1 rounded-md border border-accent bg-input px-1.5 text-base outline-none focus:ring-3 focus:ring-ring" aria-label="Name" value={text}
      ref={(el) => { if (el && document.activeElement !== el && !done.current) { el.focus(); el.select() } }}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={() => finish(text.trim() || null)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') finish(text.trim() || null); if (e.key === 'Escape') finish(null) }}
    />
  )
}

// ---------- catalog ----------
interface CatalogProps {
  options: MenuOption[]
  canEdit: boolean
  onDrag: (e: PointerEvent, p: Payload) => void
  onAddTo: (e: Entry, menu: string) => void
  onEdit: (e: Entry) => void
  onNew: () => void
}

export function searchCatalog(entries: Entry[], query: string, topic: string | null): Entry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter((e) => {
    if (topic && !(topic === OTHER ? !e.topics.length : e.topics.includes(topic))) return false
    const text = [e.label, e.description, e.publisher, ...e.topics, e.url].join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

function Catalog({ options, canEdit, onDrag, onAddTo, onEdit, onNew }: CatalogProps) {
  const p = plugins
  const [query, setQuery] = useState('')
  const [topic, setTopic] = useState<string | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const { entries, usage, topics } = useMemo(() => {
    const all = p.model!.catalog(AVAILABLE)
    const t = [...new Set(all.flatMap((e) => e.topics))].sort()
    return { entries: all, usage: p.model!.usage(PLACES.map((x) => x.iri)), topics: all.some((e) => !e.topics.length) ? [...t, OTHER] : t }
  }, [p.version])
  const shown = searchCatalog(entries, query, topic && topics.includes(topic) ? topic : null)
  const label = (iri: string) => options.find((o) => o.iri === iri)?.label ?? ''
  const own = shippedEntries()

  return (
    <section class="flex min-w-0 flex-col rounded-xl border border-border bg-chrome-2 md:sticky md:top-3 md:max-h-[calc(100vh-150px)]" aria-label="Plugin catalog">
      <header class="flex flex-col gap-2 border-b border-border px-3.5 pt-2.5 pb-2.5">
        <div class="flex items-center gap-2">
          <h2 class="text-[14px] font-semibold">Plugin catalog</h2>
          <span class="flex-1 text-sm text-muted" data-count={shown.length}>{shown.length === entries.length ? `${entries.length} plugins` : `${shown.length} of ${entries.length}`}</span>
          <Button size="sm" disabled={!canEdit} onClick={onNew}><Plus size={13} />Add your own…</Button>
        </div>
        <div class="relative">
          <Search size={14} class="pointer-events-none absolute top-2.25 left-2.5 text-muted" />
          <Input class="w-full pl-8" type="search" aria-label="Search plugins" placeholder="Search by name, description or publisher" value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
        </div>
        <div class="flex flex-wrap gap-1" role="group" aria-label="Topics">
          {[null, ...topics].map((t) => (
            <button key={t ?? ''} type="button" aria-pressed={topic === t} onClick={() => setTopic(t)}
              class={cn('h-6 rounded-full border px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring', topic === t ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-bg hover:bg-hover')}>{t ?? 'All'}</button>
          ))}
        </div>
      </header>
      <ul class="min-h-0 flex-1 overflow-auto p-1.5" role="list" onKeyDown={(e) => { if (!(e.target as Element).closest('input,select,button') && walkRows(e, e.currentTarget)) e.preventDefault() }}>
        {shown.map((e, n) => {
          const t = targetOf(e)
          const dead = deadLink(e)
          const used = [...new Set(usage.get(e.iri) ?? [])]
          return (
            <li key={e.iri}>
              <div
                data-row="entry" data-label={e.label} tabIndex={at === e.iri || (!shown.some((x) => x.iri === at) && n === 0) ? 0 : -1} aria-label={e.label} role="group"
                onFocus={() => setAt(e.iri)} onPointerDown={(ev) => onDrag(ev, { from: 'catalog', iri: e.iri, label: e.label })}
                onKeyDown={(ev) => { if (ev.key === 'Enter' && ev.target === ev.currentTarget) { ev.preventDefault(); ev.currentTarget.querySelector<HTMLElement>('select')?.focus() } }}
                class="group flex cursor-grab items-start gap-2.5 rounded-lg px-2 py-2 outline-none select-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
              >
                <EntryIcon entry={e} size={22} class="mt-0.5" />
                <div class="min-w-0 flex-1">
                  <p class="flex flex-wrap items-baseline gap-x-2 text-base">
                    <b class="font-medium">{e.label}</b>
                    {e.publisher && <span class="text-sm text-muted">{e.publisher}</span>}
                    {!own.has(e.iri) && <Badge>Yours</Badge>}
                  </p>
                  {e.description && <p class="text-sm text-muted">{e.description}</p>}
                  {t.do === 'none' && <p class="mt-0.5 flex items-start gap-1 text-sm text-warn"><TriangleAlert size={13} class="mt-0.5 shrink-0" /><span><b class="font-medium">Unavailable.</b> {t.reason}</span></p>}
                  {dead && <p class="mt-0.5 flex items-start gap-1 text-sm text-warn"><TriangleAlert size={13} class="mt-0.5 shrink-0" /><span><b class="font-medium">Dead link.</b> {dead}</span></p>}
                  {used.length > 0 && <p class="mt-0.5 text-xs text-muted">In {used.map(label).filter(Boolean).join(', ')}</p>}
                </div>
                <div class="flex shrink-0 items-center gap-0.5">
                  <IconButton size="icon-sm" label={`Open ${e.label}`} disabled={t.do === 'none' || t.do === 'menu'} onClick={(ev) => runEntry(e, ev.altKey)}><ArrowUpRight size={14} /></IconButton>
                  {t.do === 'web' && <IconButton size="icon-sm" label={`Open ${e.label} in browser`} onClick={() => runEntry(e, true)}><Globe size={13} /></IconButton>}
                  {t.do === 'page' && FORMS.some((f) => t.uri === 'kitchen:' + f.id) && <IconButton size="icon-sm" label={`Settings of ${e.label}`} onClick={() => openPage('kitchen:plugin-settings#' + t.uri.slice(8))}><Settings size={13} /></IconButton>}
                  <IconButton size="icon-sm" label={`Edit ${e.label}`} disabled={!canEdit} onClick={() => onEdit(e)}><Pencil size={13} /></IconButton>
                  <select class={cn(selectBox, 'w-20')} aria-label={`Add ${e.label} to`} disabled={!canEdit} value="" onChange={(ev) => { const s = ev.target as HTMLSelectElement; const v = s.value; s.value = ''; if (v) onAddTo(e, v) }}>
                    <option value="">Add to…</option>
                    {options.map((o) => <option key={o.iri} value={o.iri} disabled={used.includes(o.iri)}>{o.label}{used.includes(o.iri) ? ' ✓' : ''}</option>)}
                  </select>
                </div>
              </div>
            </li>
          )
        })}
        {!shown.length && (
          <li class="px-3 py-6 text-center text-muted">
            No plugin matches{query && ` “${query}”`}. <button type="button" class="text-accent hover:underline" onClick={() => { setQuery(''); setTopic(null) }}>Show all</button>
          </li>
        )}
      </ul>
    </section>
  )
}

function DefaultsDialog({ onClose, onDone }: { onClose: () => void; onDone: (error?: string) => void }) {
  const [catalog, setCatalog] = useState(false)
  return (
    <Dialog title="Restore defaults" icon={<RotateCcw size={17} />} onClose={onClose}>
      <Muted>The menus, quick buttons and hamburger menu go back to how Data Kitchen ships them. You can undo this.</Muted>
      <Switch label="Also restore the catalog (removes the plugins you added and your changes to entries)" checked={catalog} onChange={setCatalog} />
      <div class="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" id="dk-restore" onClick={() => { const r = plugins.restoreDefaults(catalog); onDone(r.ok ? undefined : r.error) }}>Restore</Button>
      </div>
    </Dialog>
  )
}
