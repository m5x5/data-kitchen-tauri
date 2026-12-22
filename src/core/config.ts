/**
 * App configuration (settings + bookmarks) and session state (tabs, recent pages).
 * Both are JSON documents persisted by the Rust side in the app config dir
 * (config.json / state.json); see src-tauri/src/store.rs. Everything read from disk
 * goes through normalizeConfig / normalizeState so a hand-edited or old file can
 * never break start-up.
 */
import type { HistorySnapshot } from './history'
import { normalizeLocations, type PodLocation } from '../features/accounts/routing'

export interface Bookmark {
  id: string
  label: string
  uri: string
}

export interface Issuer {
  name: string
  uri: string
}

export type Appearance = 'system' | 'light' | 'dark'

export interface AppConfig {
  version: 1
  /** Home page ("~" and the Home button). */
  home: string
  /** Expansion of "/" shortcuts. */
  remoteBase: string
  /** Optional override of "./" (normally the embedded pod's URL). */
  localBaseOverride: string
  /** What a new window shows: the restored tabs, or the home page. */
  restoreTabs: boolean
  /** Without restored tabs: show the last visited page instead of the home page. */
  reopenLast: boolean
  bookmarks: Bookmark[]
  /** Identity providers offered in the login dialog (search + pick). */
  issuers: Issuer[]
  /** Known pods, in the user's order, and which account answers them (features/accounts). */
  podLocations: PodLocation[]
  /** Last issuer used to log in (pre-selected in the dialog). */
  lastIssuer: string
  panes: { enabled: boolean; urls: string[] }
  pod: { autostart: boolean; preferredPort: number; ownerWebId: string; trustedIssuers: string[]; ssrfAllowIpv4: string }
  appearance: Appearance
  /** Text size of the whole app: 1 = normal (Settings: small, medium, large; View → Zoom). */
  textZoom: number
  /** Retry GETs that fail with a CORS/network error through the Rust side. */
  corsFallback: boolean
}

export interface RecentPage {
  uri: string
  title: string
  visited: number
}

export interface TabState {
  id: string
  history: HistorySnapshot
  /** Last shown title, so restored background tabs are labelled before they first render. */
  title?: string
}

export interface AppState {
  version: 1
  tabs: TabState[]
  activeTab: number
  recent: RecentPage[]
}

/**
 * Neutral defaults for a fresh install: nothing points at a particular person's pod. The user's own
 * addresses, bookmarks and pane list live in his config.json, which is never rewritten by them.
 */

/** Owner of the embedded pod until the user sets one (Settings → Local pod). ".invalid" never resolves. */
export const NO_OWNER = 'https://owner.invalid/profile/card#me'

/** Issuers whose tokens the embedded pod accepts by default: the public providers below. */
export const DEFAULT_TRUSTED_ISSUERS = [
  'https://solidcommunity.net/', 'https://solidweb.org/', 'https://solidweb.me/', 'https://login.inrupt.com/',
  'https://teamid.live/', 'https://datapod.igrant.io/', 'https://idp.use.id/',
]

export const DEFAULT_ISSUERS: Issuer[] = [
  { name: 'solidcommunity.net', uri: 'https://solidcommunity.net/' },
  { name: 'solidweb.org', uri: 'https://solidweb.org/' },
  { name: 'solidweb.me', uri: 'https://solidweb.me/' },
  { name: 'Inrupt PodSpaces', uri: 'https://login.inrupt.com/' },
  { name: 'teamid.live', uri: 'https://teamid.live/' },
  { name: 'Data Pod (igrant.io)', uri: 'https://datapod.igrant.io/' },
  { name: 'use.id', uri: 'https://idp.use.id/' },
]

/** Runtime panes are off by default and the list starts empty: loading remote code is a choice. */
export const DEFAULT_PANE_URLS: string[] = []

export const DEFAULT_BOOKMARKS: Bookmark[] = [
  { id: 'bm-local-pod', label: 'Local pod', uri: './' },
  { id: 'bm-local-public', label: 'Local pod: public files', uri: './public/' },
  { id: 'bm-dbpedia', label: 'DBpedia: Tim Berners-Lee', uri: 'http://dbpedia.org/resource/Tim_Berners-Lee' },
  { id: 'bm-wikidata', label: 'Wikidata: Tim Berners-Lee', uri: 'http://www.wikidata.org/entity/Q80' },
  { id: 'bm-foaf', label: 'Vocabulary: FOAF', uri: '@foaf' },
]

export function defaultConfig(): AppConfig {
  return {
    version: 1,
    home: 'kitchen:start',
    remoteBase: '',
    localBaseOverride: '',
    restoreTabs: true,
    reopenLast: true,
    bookmarks: DEFAULT_BOOKMARKS.map((b) => ({ ...b })),
    issuers: DEFAULT_ISSUERS.map((i) => ({ ...i })),
    podLocations: [],
    lastIssuer: '',
    panes: { enabled: false, urls: [...DEFAULT_PANE_URLS] },
    pod: { autostart: true, preferredPort: 47392, ownerWebId: NO_OWNER, trustedIssuers: [...DEFAULT_TRUSTED_ISSUERS], ssrfAllowIpv4: '' },
    appearance: 'system',
    textZoom: 1,
    corsFallback: true,
  }
}

export function defaultState(): AppState {
  return { version: 1, tabs: [], activeTab: 0, recent: [] }
}

const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d)
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)

export function newId(prefix = 'id'): string {
  const rnd = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${rnd}`
}

function normBookmarks(v: unknown, d: Bookmark[]): Bookmark[] {
  if (!Array.isArray(v)) return d
  const seen = new Set<string>()
  const out: Bookmark[] = []
  for (const b of v) {
    if (!b || typeof b !== 'object') continue
    const uri = str((b as any).uri, '').trim()
    if (!uri) continue
    let id = str((b as any).id, '') || newId('bm')
    if (seen.has(id)) id = newId('bm')
    seen.add(id)
    out.push({ id, uri, label: str((b as any).label, '').trim() || uri })
  }
  return out
}

function normIssuers(v: unknown, d: Issuer[]): Issuer[] {
  if (!Array.isArray(v)) return d
  const out = v
    .filter((i) => i && typeof i === 'object' && typeof (i as any).uri === 'string' && (i as any).uri)
    .map((i: any) => ({ name: str(i.name, i.uri), uri: i.uri }))
  return out.length ? out : d
}

export const MIN_ZOOM = 0.7
export const MAX_ZOOM = 2
export function clampZoom(z: unknown): number {
  return typeof z === 'number' && Number.isFinite(z) ? Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 100) / 100 : 1
}

/** What to show at start when no tabs are restored. */
export function startPage(c: AppConfig, s: AppState): string {
  return (c.reopenLast && !c.restoreTabs && s.recent[0]?.uri) || c.home
}

export function normalizeConfig(raw: unknown): AppConfig {
  const d = defaultConfig()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as any
  const port = Number(r.pod?.preferredPort)
  return {
    version: 1,
    home: str(r.home, d.home) || d.home,
    remoteBase: str(r.remoteBase, d.remoteBase),
    localBaseOverride: str(r.localBaseOverride, ''),
    restoreTabs: bool(r.restoreTabs, d.restoreTabs),
    reopenLast: bool(r.reopenLast, d.reopenLast),
    bookmarks: normBookmarks(r.bookmarks, d.bookmarks),
    issuers: normIssuers(r.issuers, d.issuers),
    podLocations: normalizeLocations(r.podLocations),
    lastIssuer: str(r.lastIssuer, d.lastIssuer),
    panes: {
      enabled: bool(r.panes?.enabled, d.panes.enabled),
      urls: Array.isArray(r.panes?.urls) ? r.panes.urls.filter((u: unknown) => typeof u === 'string' && u.trim()).map((u: string) => u.trim()) : d.panes.urls,
    },
    pod: {
      autostart: bool(r.pod?.autostart, d.pod.autostart),
      preferredPort: Number.isInteger(port) && port > 1024 && port < 65536 ? port : d.pod.preferredPort,
      ownerWebId: typeof r.pod?.ownerWebId === 'string' && r.pod.ownerWebId.startsWith('https://') ? r.pod.ownerWebId : d.pod.ownerWebId,
      trustedIssuers: Array.isArray(r.pod?.trustedIssuers) && r.pod.trustedIssuers.some((x: unknown) => typeof x === 'string' && x.trim())
        ? r.pod.trustedIssuers.filter((x: unknown) => typeof x === 'string' && x.trim()).map((x: string) => x.trim())
        : d.pod.trustedIssuers,
      ssrfAllowIpv4: str(r.pod?.ssrfAllowIpv4, d.pod.ssrfAllowIpv4),
    },
    appearance: ['system', 'light', 'dark'].includes(r.appearance) ? r.appearance : d.appearance,
    textZoom: clampZoom(r.textZoom),
    corsFallback: bool(r.corsFallback, d.corsFallback),
  }
}

export function normalizeState(raw: unknown): AppState {
  const d = defaultState()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as any
  const tabs: TabState[] = Array.isArray(r.tabs)
    ? r.tabs
        .filter((t: any) => t && Array.isArray(t.history?.entries) && t.history.entries.length)
        .map((t: any) => ({
          id: str(t.id, '') || newId('tab'),
          history: { entries: t.history.entries.filter((e: unknown) => typeof e === 'string'), index: Number(t.history.index) || 0 },
          ...(typeof t.title === 'string' && t.title.trim() ? { title: t.title.trim().slice(0, 200) } : {}),
        }))
    : []
  const recent: RecentPage[] = Array.isArray(r.recent)
    ? r.recent.filter((p: any) => p && typeof p.uri === 'string').map((p: any) => ({ uri: p.uri, title: str(p.title, p.uri), visited: Number(p.visited) || 0 }))
    : []
  const active = Number(r.activeTab)
  return { version: 1, tabs, activeTab: Number.isInteger(active) && active >= 0 && active < tabs.length ? active : 0, recent: recent.slice(0, MAX_RECENT) }
}

// ---- bookmarks -------------------------------------------------------------

/** `full` turns shortcuts into full addresses, so that ./public/ and its full address are the same bookmark. */
export function addBookmark(list: Bookmark[], uri: string, label?: string, full: (uri: string) => string = (u) => u): Bookmark[] {
  if (isBookmarked(list, uri, full)) return list
  return [...list, { id: newId('bm'), uri, label: (label || '').trim() || uri }]
}

export function updateBookmark(list: Bookmark[], id: string, patch: Partial<Omit<Bookmark, 'id'>>): Bookmark[] {
  return list.map((b) => (b.id === id ? { ...b, ...patch, label: (patch.label ?? b.label).trim() || (patch.uri ?? b.uri) } : b))
}

export function removeBookmark(list: Bookmark[], id: string): Bookmark[] {
  return list.filter((b) => b.id !== id)
}

export function moveBookmark(list: Bookmark[], id: string, delta: number): Bookmark[] {
  const i = list.findIndex((b) => b.id === id)
  const j = i + delta
  if (i === -1 || j < 0 || j >= list.length) return list
  const out = [...list]
  const [b] = out.splice(i, 1)
  out.splice(j, 0, b)
  return out
}

export function isBookmarked(list: Bookmark[], uri: string, full: (uri: string) => string = (u) => u): boolean {
  const want = full(uri)
  return list.some((b) => b.uri === uri || full(b.uri) === want)
}

// ---- recent pages ----------------------------------------------------------

export const MAX_RECENT = 50

export function addRecent(list: RecentPage[], uri: string, title: string, now = Date.now()): RecentPage[] {
  if (uri.startsWith('kitchen:')) return list
  const rest = list.filter((p) => p.uri !== uri)
  return [{ uri, title: title || uri, visited: now }, ...rest].slice(0, MAX_RECENT)
}
