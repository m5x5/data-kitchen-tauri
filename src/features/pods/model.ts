/** Logic of the pod browser without UI: selection, crumbs, sorting, remembered panes. */
import type { Entry } from '../files/engine/types'
import { decodeName, isInside, nameOf, parentOf, segmentOf } from '../files/engine/url'

export type Side = 'left' | 'right'

export interface PaneState {
  /** Root of the pod shown. */
  pod: string
  /** Open folder inside it. */
  path: string
  /** "auto" or the WebID that reads and writes in this pane. */
  session: string
}

export interface Saved {
  panes: Partial<Record<Side, PaneState>>
  /** Addresses added by hand. */
  added: string[]
  hidden: boolean
}

const KEY = 'dk.pods'

export function loadSaved(storage: Pick<Storage, 'getItem'>): Saved {
  const empty: Saved = { panes: {}, added: [], hidden: false }
  let v: any
  try { v = JSON.parse(storage.getItem(KEY) ?? 'null') } catch { return empty }
  if (!v || typeof v !== 'object') return empty
  const http = (x: unknown): x is string => typeof x === 'string' && /^https?:\/\/[^/]+\/(.*\/)?$/.test(x)
  const pane = (p: any): PaneState | undefined => (p && http(p.pod) && http(p.path) && isInside(p.path, p.pod) ? { pod: p.pod, path: p.path, session: typeof p.session === 'string' ? p.session : 'auto' } : undefined)
  return {
    panes: { left: pane(v.panes?.left), right: pane(v.panes?.right) },
    added: Array.isArray(v.added) ? [...new Set<string>(v.added.filter(http))] : [],
    hidden: v.hidden === true,
  }
}

export function save(storage: Pick<Storage, 'setItem'>, s: Saved): void {
  try { storage.setItem(KEY, JSON.stringify(s)) } catch { /* storage full or off: only the memory of the panes is lost */ }
}

export function crumbs(pod: string, path: string): { url: string; label: string }[] {
  const out: { url: string; label: string }[] = []
  for (let u: string | null = path; u && isInside(u, pod); u = parentOf(u)) out.unshift({ url: u, label: decodeName(segmentOf(u)) || nameOf(u) })
  return out
}

/** Dot files and editor leftovers, as the original's "hide" setting. */
export const isHidden = (name: string) => /^[.#]|~$/.test(name)

export function visible(entries: Entry[], filter: string, showHidden: boolean): Entry[] {
  const f = filter.trim().toLowerCase()
  const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  return entries
    .filter((e) => (showHidden || !isHidden(nameOf(e.url))) && (!f || nameOf(e.url).toLowerCase().includes(f)))
    .sort((a, b) => Number(b.container) - Number(a.container) || names.compare(nameOf(a.url), nameOf(b.url)))
}

export interface Selection {
  urls: string[]
  /** Where a Shift selection starts. */
  anchor: string | null
  focus: string | null
}
export const NONE: Selection = { urls: [], anchor: null, focus: null }

export function select(list: Entry[], sel: Selection, url: string, keys: { shift?: boolean; meta?: boolean }): Selection {
  const all = list.map((e) => e.url)
  if (keys.shift && sel.anchor && all.includes(sel.anchor)) {
    const [a, b] = [all.indexOf(sel.anchor), all.indexOf(url)].sort((x, y) => x - y)
    return { urls: all.slice(a, b + 1), anchor: sel.anchor, focus: url }
  }
  if (keys.meta) return { urls: sel.urls.includes(url) ? sel.urls.filter((u) => u !== url) : [...sel.urls, url], anchor: url, focus: url }
  return { urls: [url], anchor: url, focus: url }
}

/** Why these items cannot be dropped into a folder, or null. */
export function dropProblem(items: string[], folder: string): string | null {
  if (!items.length) return 'Nothing is selected'
  if (items.some((i) => i.endsWith('/') && isInside(folder, i))) return 'A folder cannot go into itself'
  if (items.every((i) => parentOf(i) === folder)) return 'Already in this folder'
  return null
}
