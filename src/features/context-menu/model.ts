/** Context menu: what was clicked, and which entries that gets. Pure logic, tested without the app. */

export interface Target {
  uri: string
  /** "link": an ordinary link; "item": something shown by the databrowser (about="…"). */
  kind: 'link' | 'item'
}
export type Hit = { menu: 'native' } | { menu: 'app'; target: Target | null }

const TEXT_INPUT = /^(text|search|url|email|tel|password|number|date|datetime-local|month|time|week|)$/i

interface El { tagName?: string; getAttribute?: (n: string) => string | null; isContentEditable?: boolean }

/** `<uri>`, `uri` or nothing: blank nodes and page-internal references are not addresses. */
export function webAddress(value: string | null | undefined, base?: string): string | null {
  const v = value?.trim().replace(/^<([\s\S]*)>$/, '$1')
  if (!v || v.startsWith('#') || v.startsWith('_:')) return null
  try {
    const u = new URL(v, base)
    return /^(https?|mailto):$/.test(u.protocol) ? u.href : null
  } catch { return null }
}

/**
 * Walk from the clicked element outwards (composedPath, so into shadow roots too): text fields keep
 * their normal menu; the nearest link or databrowser item is the target. The original only looked at
 * the element itself, so a click on an icon inside a link missed it.
 */
export function hit(path: unknown[], appOrigin: string): Hit {
  for (const n of path as El[]) {
    if (!n || typeof n.getAttribute !== 'function') continue
    const tag = n.tagName?.toUpperCase()
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && TEXT_INPUT.test(n.getAttribute('type') ?? '')) || n.isContentEditable) return { menu: 'native' }
    const own = (u: string | null) => (u && new URL(u).origin !== appOrigin ? u : null)
    const href = tag === 'A' || tag === 'AREA' ? own(webAddress(n.getAttribute('href'), appOrigin + '/')) : own(webAddress(n.getAttribute('data-uri')))
    if (href) return { menu: 'app', target: { uri: href, kind: 'link' } }
    const about = own(webAddress(n.getAttribute('about')))
    if (about) return { menu: 'app', target: { uri: about, kind: 'item' } }
  }
  return { menu: 'app', target: null }
}

export type ActionId =
  | 'rebase' | 'new-tab' | 'web' | 'browser' | 'copy' | 'save-pod' | 'save-mac' | 'transfer' | 'sync' | 'query' | 'graph' | 'edit-setup' | `edit:${number}`
  | 'up' | 'back' | 'forward' | 'reload' | 'devtools'
export interface Entry { id: ActionId; label: string; disabled?: boolean }

export interface MenuContext {
  target: Target | null
  /** Address shown in the tab, null on pages of the app. */
  page: string | null
  canBack: boolean
  canForward: boolean
  canUp: boolean
  editors: { name: string }[]
  /** "Copy and sync" is part of this build. */
  transfer: boolean
}

/** Groups of entries, separated by lines in the menu. */
export function entries(c: MenuContext): Entry[][] {
  const t = c.target
  if (t && t.uri.startsWith('mailto:')) return [[{ id: 'browser', label: 'Write e-mail' }, { id: 'copy', label: 'Copy link' }], navigation(c)]
  const it = t ? 'this item' : 'this page'
  const uri = t?.uri ?? c.page
  const folder = !!uri && /\/$/.test(uri.replace(/[?#].*$/, ''))
  const groups: Entry[][] = []
  if (t) {
    groups.push([
      { id: 'rebase', label: 'Rebase databrowser to this item' },
      { id: 'new-tab', label: 'Open in new tab' },
      { id: 'web', label: 'Open in web page view' },
      { id: 'browser', label: 'Open link in default browser' },
      { id: 'copy', label: 'Copy link' },
    ])
  } else if (uri) {
    groups.push([
      { id: 'web', label: 'Open this page in web page view' },
      { id: 'browser', label: 'Open this page in default browser' },
      { id: 'copy', label: 'Copy page address' },
    ])
  }
  if (uri) {
    groups.push([
      { id: 'save-pod', label: `Save ${it} to a pod…` },
      { id: 'save-mac', label: `Save ${it} to this Mac…` },
      ...(c.transfer ? [{ id: 'transfer' as const, label: 'Copy or move to another pod…' }] : []),
      ...(c.transfer && folder ? [{ id: 'sync' as const, label: 'Keep in sync with another pod…' }] : []),
      { id: 'query', label: `Query ${it} with SPARQL` },
      { id: 'graph', label: `Show ${it} as a graph` },
    ])
    if (!folder) {
      groups.push(c.editors.length
        ? c.editors.map((e, i) => ({ id: `edit:${i}` as const, label: `Edit with ${e.name}` }))
        : [{ id: 'edit-setup', label: 'Edit with… (choose editors)' }])
    }
  }
  groups.push(navigation(c))
  return groups
}

function navigation(c: MenuContext): Entry[] {
  return [
    { id: 'up', label: 'Move up a level from the current page', disabled: !c.canUp },
    { id: 'back', label: 'Back', disabled: !c.canBack },
    { id: 'forward', label: 'Forward', disabled: !c.canForward },
    { id: 'reload', label: 'Reload' },
    { id: 'devtools', label: 'Web Inspector' },
  ]
}

/** Keep the menu inside the window. */
export function place(x: number, y: number, w: number, h: number, vw: number, vh: number): { left: number; top: number } {
  const m = 6
  return { left: Math.max(m, x + w + m > vw ? x - w : x), top: Math.max(m, Math.min(y, vh - h - m)) }
}
