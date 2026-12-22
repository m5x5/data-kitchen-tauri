/**
 * Which account answers which pod. Pure logic, unit-tested in tests/accounts-routing.test.ts.
 *
 * Rule, for a request to <url>:
 *  1. Only http(s) URLs inside a pod prefix can get a login. Everything else is anonymous.
 *  2. The longest matching prefix wins. A pod location the user assigned to an account ("explicit")
 *     beats an account's own pod at the same prefix.
 *  3. Between accounts that own the same prefix (the embedded pod trusts several), the active
 *     account answers, then the first in the list.
 *  4. An explicit assignment to an account that is not logged in, or to "nobody", means anonymous:
 *     it never falls through to another account.
 */

/** Pod location assigned to nobody: always read anonymously. */
export const ANONYMOUS = 'anonymous'

export type AccountStatus =
  | 'ready'       // logged in
  | 'connecting'  // silent login running
  | 'signed-out'  // remembered, but logged out for now
  | 'rejected'    // the provider no longer accepts the remembered login
  | 'unreachable' // provider not reachable; retried every minute and when the Mac is online again
  | 'locked'      // the macOS Keychain refused access

export interface Account {
  webId: string
  issuer: string
  /** Pod prefixes this account's login may be sent to. */
  pods: string[]
  status: AccountStatus
  /** Set if a login is remembered on this Mac (Rust account id). */
  rememberedId: string | null
  /** The normal (redirect) login of the page belongs to this account. */
  session: boolean
  email?: string
  createdAt?: number
  message?: string
}

export interface PodLocation {
  uri: string
  name: string
  /** WebID that answers this pod, ANONYMOUS, or undefined = decide automatically. */
  account?: string
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/

/** Normalised pod prefix (absolute, ends in "/"); throws with a reason if a login must not go there. */
export function podPrefix(raw: string): string {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw new Error(`"${raw}" is not an address`) }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.test(u.hostname))) throw new Error('A pod address must start with https://')
  if (u.username || u.password) throw new Error('A pod address must not contain credentials')
  return u.origin + (u.pathname.endsWith('/') ? u.pathname : u.pathname + '/')
}

/** Is url the pod itself or something inside it? Compares parsed URLs, never raw strings. */
export function isInside(url: string, prefix: string): boolean {
  try {
    const u = new URL(url)
    if (u.username || u.password) return false
    const p = podPrefix(prefix)
    const href = u.origin + u.pathname
    return href.startsWith(p) || href + '/' === p
  } catch {
    return false
  }
}

/** The pod root a WebID implies ("…/alice/profile/card#me" → "…/alice/"), or null if it implies none. */
export function podRootOfWebId(webId: string): string | null {
  try {
    const u = new URL(webId)
    const m = /^(.*\/)profile\/card(\.ttl)?$/.exec(u.pathname)
    if (m) return podPrefix(u.origin + m[1])
    return u.pathname === '/' ? podPrefix(u.origin + '/') : null
  } catch {
    return null
  }
}

export function uniquePods(list: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const p of list) {
    if (!p) continue
    try {
      const n = podPrefix(p)
      if (!out.includes(n)) out.push(n)
    } catch { /* not a pod address */ }
  }
  return out
}

export function sameIssuer(a: string, b: string): boolean {
  try { return new URL(a).href.replace(/\/+$/, '') === new URL(b).href.replace(/\/+$/, '') } catch { return false }
}

/** The most specific explicit assignment covering url: a WebID, ANONYMOUS, or null if there is none. */
export function explicitFor(url: string, locations: PodLocation[]): { prefix: string; account: string } | null {
  let best: { prefix: string; account: string } | null = null
  for (const l of locations) {
    if (!l.account || !isInside(url, l.uri)) continue
    const prefix = podPrefix(l.uri)
    if (!best || prefix.length > best.prefix.length) best = { prefix, account: l.account }
  }
  return best
}

export function resolveAccount(url: string, accounts: Account[], locations: PodLocation[], activeWebId: string | null): Account | null {
  const explicit = explicitFor(url, locations)
  let best: { len: number; active: boolean; account: Account } | null = null
  for (const account of accounts) {
    if (account.status !== 'ready') continue
    for (const p of account.pods) {
      if (!isInside(url, p)) continue
      const len = podPrefix(p).length
      const active = account.webId === activeWebId
      if (!best || len > best.len || (len === best.len && active && !best.active)) best = { len, active, account }
    }
  }
  if (explicit && explicit.prefix.length >= (best?.len ?? 0)) {
    if (explicit.account === ANONYMOUS) return null
    return accounts.find((a) => a.webId === explicit.account && a.status === 'ready') ?? null
  }
  return best?.account ?? null
}

/** May this one account answer url? (accounts.fetchFor: the caller has chosen the account.) */
export function mayServe(url: string, account: Account, locations: PodLocation[]): boolean {
  if (account.status !== 'ready') return false
  const explicit = explicitFor(url, locations)
  const own = account.pods.filter((p) => isInside(url, p)).reduce((n, p) => Math.max(n, podPrefix(p).length), 0)
  if (explicit && explicit.prefix.length >= own) return explicit.account === account.webId
  return own > 0
}

/** Pod locations from config.json: valid, unique addresses in the user's order. */
export function normalizeLocations(v: unknown): PodLocation[] {
  if (!Array.isArray(v)) return []
  const out: PodLocation[] = []
  for (const l of v) {
    if (!l || typeof l !== 'object' || typeof (l as any).uri !== 'string') continue
    let uri: string
    try { uri = podPrefix((l as any).uri) } catch { continue }
    if (out.some((x) => x.uri === uri)) continue
    const name = typeof (l as any).name === 'string' && (l as any).name.trim() ? (l as any).name.trim() : podName(uri)
    const account = (l as any).account
    out.push({ uri, name, ...(typeof account === 'string' && account ? { account } : {}) })
  }
  return out
}

/** Default label of a pod: host plus path. */
export function podName(uri: string): string {
  try {
    const u = new URL(uri)
    return u.host + u.pathname.replace(/\/$/, '')
  } catch {
    return uri
  }
}

export function move<T>(list: T[], index: number, delta: number): T[] {
  const j = index + delta
  if (index < 0 || index >= list.length || j < 0 || j >= list.length) return list
  const out = [...list]
  const [x] = out.splice(index, 1)
  out.splice(j, 0, x)
  return out
}
