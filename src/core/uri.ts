/**
 * URI shortcuts of the address bar (kept from the original Data Kitchen):
 *   "./x"          -> <localBase>x      (the embedded local pod)
 *   "/x"           -> <remoteBase>x     (the configured remote pod, e.g. a pod on your home server)
 *   "~" or "~/x"   -> <home>x           (home page / home pod)
 *   "@prefix:term" -> <namespace>term   (well-known RDF prefixes)
 *   "example.org"  -> https://example.org/
 *   "kitchen:..."  -> internal pages: the built-ins below plus every feature page (src/features/)
 */
import { PREFIXES } from './prefixes'

export interface ExpandOptions {
  localBase?: string | null
  remoteBase?: string | null
  home?: string | null
  prefixes?: Record<string, string>
}

export type ExpandResult = { ok: true; uri: string } | { ok: false; error: string }

export const INTERNAL_SCHEME = 'kitchen:'
export const INTERNAL_PAGES = ['start', 'settings', 'help', 'about', 'bookmarks'] as const
/** A page id: a built-in or a registered feature page. */
export type InternalPage = string

const pages = new Map<string, string>([
  ['start', 'New Tab'], ['settings', 'Settings'], ['help', 'Help'], ['about', 'About'], ['bookmarks', 'Bookmarks'],
])

/** Make kitchen:<id> a valid address (called by the feature registry). */
export function registerInternalPage(id: string, title?: string): void {
  if (!pages.has(id) || title) pages.set(id, title ?? pages.get(id) ?? id)
}

export function isInternal(uri: string): boolean {
  return uri.startsWith(INTERNAL_SCHEME)
}

export function internalPage(uri: string): InternalPage | null {
  if (!isInternal(uri)) return null
  const name = uri.slice(INTERNAL_SCHEME.length).split(/[?#]/)[0]
  return pages.has(name) ? name : null
}

function ensureSlash(base: string): string {
  return base.endsWith('/') ? base : base + '/'
}

function join(base: string, rest: string): string {
  return ensureSlash(base) + rest.replace(/^\/+/, '')
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const HOSTLIKE_RE = /^(localhost|127\.0\.0\.1|\[[0-9a-fA-F:]+\]|[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+)(:\d+)?([/?#].*)?$/

export function expandUri(raw: string, opts: ExpandOptions = {}): ExpandResult {
  const input = (raw ?? '').trim()
  if (!input) return { ok: false, error: 'Enter an address' }

  if (isInternal(input)) {
    return internalPage(input) ? { ok: true, uri: input } : { ok: false, error: `Unknown page ${input}` }
  }

  if (input === '.' || input.startsWith('./')) {
    if (!opts.localBase) return { ok: false, error: 'The local pod is not running, so "./" cannot be expanded' }
    return { ok: true, uri: normalize(join(opts.localBase, input.slice(input === '.' ? 1 : 2))) }
  }

  if (input === '~' || input.startsWith('~/')) {
    if (!opts.home) return { ok: false, error: 'No home page configured' }
    return { ok: true, uri: normalize(input === '~' ? opts.home : join(opts.home, input.slice(2))) }
  }

  if (input.startsWith('/') && !input.startsWith('//')) {
    if (!opts.remoteBase) return { ok: false, error: 'No remote base configured for "/" shortcuts (Settings → Shortcuts)' }
    return { ok: true, uri: normalize(join(opts.remoteBase, input.slice(1))) }
  }

  if (input.startsWith('@')) {
    const body = input.slice(1)
    const colon = body.indexOf(':')
    const prefix = (colon === -1 ? body : body.slice(0, colon)).toLowerCase()
    const term = colon === -1 ? '' : body.slice(colon + 1)
    const ns = (opts.prefixes ?? PREFIXES)[prefix]
    if (!ns) return { ok: false, error: `Unknown prefix "@${prefix}"` }
    // "@foaf" shows the vocabulary document itself
    return { ok: true, uri: term ? ns + term : ns.replace(/#$/, '') }
  }

  if (input.startsWith('//')) return validate('https:' + input)

  if (SCHEME_RE.test(input) && !HOSTLIKE_RE.test(input)) return validate(input)

  if (HOSTLIKE_RE.test(input)) {
    const local = /^(localhost|127\.0\.0\.1|\[)/.test(input)
    return validate((local ? 'http://' : 'https://') + input)
  }

  return { ok: false, error: `"${input}" is not an address. Try https://…, ./ for the local pod or / for your remote pod.` }
}

function validate(uri: string): ExpandResult {
  try {
    const u = new URL(uri)
    if (!['http:', 'https:'].includes(u.protocol)) {
      return { ok: false, error: `Unsupported scheme ${u.protocol} (only http and https)` }
    }
    return { ok: true, uri: u.href }
  } catch {
    return { ok: false, error: `Bad address: ${uri}` }
  }
}

function normalize(uri: string): string {
  try { return new URL(uri).href } catch { return uri }
}

/** The container one level up ("Up" button). Returns null at the origin root. */
export function parentUri(uri: string): string | null {
  let u: URL
  try { u = new URL(uri) } catch { return null }
  if (!/^https?:$/.test(u.protocol)) return null
  u.hash = ''
  u.search = ''
  let path = u.pathname
  if (path === '/' || path === '') return null
  if (path.endsWith('/')) path = path.slice(0, -1)
  path = path.slice(0, path.lastIndexOf('/') + 1)
  u.pathname = path || '/'
  return u.href
}

/** Short form for tab titles: last path segment or host. */
export function shortTitle(uri: string): string {
  if (isInternal(uri)) {
    const p = internalPage(uri)
    return p ? pages.get(p) ?? p : uri
  }
  try {
    const u = new URL(uri)
    if (u.hash && u.hash.length > 1) return decodeURIComponent(u.hash.slice(1))
    const segs = u.pathname.split('/').filter(Boolean)
    if (segs.length === 0) return u.host
    const last = decodeURIComponent(segs[segs.length - 1])
    return u.pathname.endsWith('/') ? last + '/' : last
  } catch {
    return uri
  }
}

/** Display a URI relative to a base as "./x" when it lies inside the local pod. */
export function contractUri(uri: string, localBase?: string | null): string {
  if (localBase && uri.startsWith(ensureSlash(localBase))) return './' + uri.slice(ensureSlash(localBase).length)
  return uri
}
