/**
 * Fetches that copying and syncing use. A login is fixed when the work begins and never replaced by
 * another one, and there is no anonymous fallback: a server may hide private files from a stranger,
 * and a sync would take hidden files for deleted ones.
 */
import { hasDotSegments } from 'zeroth-pod/src/layout.ts'

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface Login {
  webId: string
  fetch: Fetch
  /** Whether this login answers the address now. */
  answers?: (url: string) => boolean
}

export class LoggedOut extends Error {
  constructor(readonly webId: string) { super('This login is not available any more. Log in again and repeat.') }
}

/** The library's Accept header, so that both see the version of the same representation. */
export const LOOK = { accept: 'text/turtle;q=1.0, */*;q=0.8' }

export const addressOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
export const methodOf = (input: RequestInfo | URL, init?: RequestInit): string => (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
export const isRead = (method: string) => method === 'GET' || method === 'HEAD'
export const isRules = (url: string) => url.endsWith('.acl')
export const missing = (r: Response) => r.status === 404 || r.status === 410
export const versionOf = (r: Response) => r.headers.get('etag') ?? r.headers.get('last-modified') ?? ''
/** Only with such a version can a server refuse a change of something that was edited a moment before. */
export const isStrong = (version: string | null) => !!version?.startsWith('"')
export const parentOf = (url: string) => new URL(url.endsWith('/') ? '..' : '.', url).href

/** `answers` is asked before and after every request: does this login still answer the address? */
export function strict(webId: string, send: Fetch, answers: (url: string) => boolean): Login {
  return {
    webId,
    answers,
    fetch: async (input, init) => {
      const url = addressOf(input)
      if (!answers(url)) throw new LoggedOut(webId)
      const r = await send(url, { ...init, redirect: 'error', ...(isRead(methodOf(input, init)) ? { cache: 'no-cache' as const } : {}) })
      if (!answers(url)) throw new LoggedOut(webId)
      return r
    },
  }
}

/** The address if it is `root` or below it; everything else is refused. */
export function inside(root: string, input: RequestInfo | URL): string {
  const url = addressOf(input)
  if (!url.startsWith(root) || /[?#\\]/.test(url) || hasDotSegments(url.slice(root.length))) throw new Error(`Refused ${url}: it is outside ${root}`)
  return url
}

/** One spelling for addresses that certainly mean the same: this Mac's names, and escaped letters. */
export function canonical(url: string): string {
  const u = new URL(url)
  if (/^(127\.0\.0\.1|\[::1\])$/.test(u.hostname)) u.hostname = 'localhost'
  return u.origin + u.pathname.replace(/%[0-9a-f]{2}/gi, (c) => { const s = String.fromCharCode(parseInt(c.slice(1), 16)); return /[\w.~-]/.test(s) ? s : c.toUpperCase() })
}

/** Copying or syncing a folder with something inside itself would never end. */
export function overlap(x: string, y: string): string | null {
  const [a, b] = [canonical(x), canonical(y)]
  if (a === b) return 'Both are the same folder.'
  if ((a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b))) return 'One of these folders is inside the other.'
  return null
}

/** Refuses early when the login may only read. Servers that do not say are found out by the first write. */
export async function checkWritable(login: Login, folder: string, signal?: AbortSignal): Promise<void> {
  const r = await login.fetch(folder, { method: 'HEAD', signal })
  if (r.status === 401 || r.status === 403) throw new Error(`This login may not open ${folder}`)
  const user = /user="([^"]*)"/.exec(r.headers.get('wac-allow') ?? '')?.[1]
  if (r.ok && user !== undefined && !/\b(write|append)\b/.test(user)) throw new Error(`This login may only read ${folder}`)
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
export const readable = (path: string) => { try { return decodeURIComponent(path) } catch { return path } }
/** A path in a list: files by their path, rules by what they are for. */
export const what = (path: string): string => {
  if (path.endsWith('.acl')) return `the access rules of ${readable(path.slice(0, -4)) || 'the folder itself'}`
  return readable(path) || 'the folder itself'
}
