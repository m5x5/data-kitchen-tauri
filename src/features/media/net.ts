/**
 * Requests of the media and dashboard pages to public services. All of them go out without
 * cookies, login or referrer, and only when a page asks for them. Never uses the session fetch.
 */
import { backend, inTauri } from '../../backend'
import { responseFromPayload } from '../../core/fetchRouter'

const TIMEOUT_MS = 60_000

// The one place for "other sites do not learn that a request comes from this app". Set on each
// request and element of these pages, not on the whole window: logins must stay as they are.
const POLICY = 'no-referrer'
/** For fetch(): no cookies, no login, no referrer. */
export const PRIVATE_FETCH = { credentials: 'omit', referrerPolicy: POLICY } as const satisfies RequestInit
/** For <img {...PRIVATE_IMG} />. */
export const PRIVATE_IMG = { referrerpolicy: POLICY } as const
/**
 * For elements made in code. Works for pictures. WebKit ignores it on <audio> and <video> (HTML has
 * no such attribute there): their requests carry the window's origin, http://localhost:<port>/.
 */
export function withoutReferrer<T extends Element>(el: T): T {
  el.setAttribute('referrerpolicy', POLICY)
  return el
}

async function plain(url: string, service: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  const ac = new AbortController()
  const stop = () => ac.abort()
  if (init.signal?.aborted) stop()
  init.signal?.addEventListener('abort', stop)
  const timer = setTimeout(stop, TIMEOUT_MS)
  try {
    res = await window.fetch(url, { ...init, signal: ac.signal, ...PRIVATE_FETCH })
  } catch (e) {
    if (init.signal?.aborted) throw e
    if (ac.signal.aborted) throw new Error(`${service} did not answer within a minute.`)
    throw new Error(`${service} could not be reached. Check the internet connection.`)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw new Error(`${service} answered with an error (${res.status}).`)
  return res
}

/** JSON from a service that allows browser requests (CORS). */
export async function fetchJson<T = any>(url: string, service: string, init?: RequestInit): Promise<T> {
  const res = await plain(url, service, init)
  try {
    return await res.json()
  } catch {
    throw new Error(`${service} sent an answer that is not JSON.`)
  }
}

/** Charset from the Content-Type header, an XML declaration or an HTML meta tag. Default utf-8. */
export function charsetOf(contentType: string | null, head: string): string {
  const m = /charset=["']?([\w-]+)/i.exec(contentType ?? '') ?? /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)
  return (m?.[1] ?? 'utf-8').toLowerCase()
}

export function decodeText(bytes: ArrayBuffer, contentType: string | null): string {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 2048))
  try {
    return new TextDecoder(charsetOf(contentType, head)).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

/**
 * A text document from any public site (feeds, articles, calendars). Most of these sites do not
 * allow browser requests, so the Rust side fetches them: GET only, no cookies, public hosts only.
 */
export async function fetchText(url: string, accept: string): Promise<{ url: string; text: string }> {
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Only http and https addresses can be loaded.`)
  let res: Response
  if (inTauri) {
    try {
      res = responseFromPayload(await backend.proxyFetch(u.href, 'GET', accept))
    } catch (e) {
      throw new Error(`${u.hostname} could not be reached (${String((e as Error)?.message ?? e).slice(0, 160)}).`)
    }
    if (!res.ok) throw new Error(`${u.hostname} answered with an error (${res.status}).`)
  } else {
    res = await plain(u.href, u.hostname, { headers: { accept } })
  }
  return { url: res.url || u.href, text: decodeText(await res.arrayBuffer(), res.headers.get('content-type')) }
}

/** http(s) address as given by an untrusted source, or '' for anything else (javascript:, data:, …). */
export function safeHttpUrl(url: string | null | undefined, base?: string): string {
  if (!url) return ''
  try {
    const u = new URL(url.trim(), base)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : ''
  } catch {
    return ''
  }
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}

/** Run `fn` over the items, at most `limit` at a time. */
export async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const rest = [...items]
  await Promise.all(Array.from({ length: Math.min(limit, rest.length) }, async () => {
    for (let x = rest.shift(); x !== undefined; x = rest.shift()) await fn(x)
  }))
}
