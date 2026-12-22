/**
 * Accounts: several WebIDs logged in at the same time.
 *
 * Two kinds of login end up in one list:
 *  - remembered logins: a revocable client credential in the macOS Keychain. Token and DPoP key
 *    stay in Rust (src-tauri/src/accounts.rs); this page only gets a proxied fetch, limited to
 *    that account's pods.
 *  - the page's normal Solid-OIDC login (solid-logic, one at a time).
 *
 * For other features:
 *   accounts.list()            all accounts, logged in or not (see Account.status)
 *   accounts.active()          the account SolidOS acts as, or null
 *   accounts.subscribe(fn)     called on every change; returns an unsubscribe function
 *   accounts.accountFor(url)   who answers this address (routing.ts has the rule), or null = anonymous
 *   accounts.fetchFor(webId)   a fetch that uses that account inside its pods. Reads elsewhere are
 *                              anonymous; writes elsewhere are refused.
 *   accounts.pods()            known pods, each with the account that answers it
 *   accounts.fetch(url, init)  a fetch that picks the account by address
 */
import { invoke } from '@tauri-apps/api/core'
import { backend, inTauri } from '../../backend'
import { store } from '../../store'
import { responseFromPayload, type ProxyPayload } from '../../core/fetchRouter'
import { ANONYMOUS, explicitFor, mayServe, podName, podPrefix, podRootOfWebId, resolveAccount, sameIssuer, uniquePods, type Account, type AccountStatus, type PodLocation } from './routing'

export type { Account, AccountStatus, PodLocation }
export { ANONYMOUS }

export interface KnownPod {
  uri: string
  name: string
  /** In the user's list (settings), or only known from an account. */
  saved: boolean
  /** Who answers it right now; null = anonymous. */
  account: Account | null
}

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** What the Rust side reports about a remembered login. No secrets. */
export interface RememberedLogin {
  id: string
  webId: string
  issuer: string
  email: string
  pods: string[]
  createdAt: number
  status: AccountStatus
  message: string | null
}

export type RememberResult =
  | { status: 'remembered'; account: RememberedLogin }
  | { status: 'chooseWebId'; flow: string; webIds: string[] }

export interface ForgetResult {
  /** "forgotten": gone from this Mac. "revokeFailed": nothing was deleted, see message. */
  status: 'forgotten' | 'revokeFailed'
  /** The provider confirmed that the login no longer works. */
  revoked: boolean
  message: string | null
}

/** Supplied by solid.ts, which owns the page's own session. */
export interface SessionDeps {
  /** solid-logic's fetch: attaches the page session's token to whatever it is given. */
  sessionFetch: Fetch
  /** Fetch without credentials. */
  plain: Fetch
  /** pim:storage of a profile. */
  storagesOf: (webId: string) => Promise<string[]>
  /** The identity SolidOS should act as changed, or logins came or went. */
  onChange: (change: { active: boolean; lost: string[] }) => void
}

const ACTIVE_KEY = 'dk.activeAccount'
const DECLINED_KEY = 'dk.rememberDeclined'
const READ = new Set(['GET', 'HEAD', 'OPTIONS'])

export function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export class Accounts {
  private remembered: RememberedLogin[] = []
  private session: { webId: string; issuer: string; storages: string[] } | null = null
  private deps: SessionDeps | null = null
  private subs = new Set<() => void>()
  private lastActive: string | null = null
  private lastPods = new Map<string, string[]>()

  attach(deps: SessionDeps): void {
    this.deps = deps
  }

  subscribe(fn: () => void): () => void {
    this.subs.add(fn)
    return () => { this.subs.delete(fn) }
  }

  list(): Account[] {
    const pod = store.pod
    const local = (issuer: string) => (pod?.baseUrl && pod.trustedIssuers.some((i) => sameIssuer(i, issuer)) ? pod.baseUrl : null)
    const out: Account[] = this.remembered.map((r) => ({
      webId: r.webId, issuer: r.issuer, pods: uniquePods([...r.pods, local(r.issuer)]), status: r.status, rememberedId: r.id,
      session: false, email: r.email, createdAt: r.createdAt, message: r.message ?? undefined,
    }))
    const s = this.session
    if (s) {
      const assigned = store.config.podLocations.filter((l) => l.account === s.webId).map((l) => l.uri)
      const pods = uniquePods([podRootOfWebId(s.webId), ...s.storages, ...assigned, s.issuer ? local(s.issuer) : null])
      const same = out.find((a) => a.webId === s.webId)
      if (!same) out.push({ webId: s.webId, issuer: s.issuer, pods, status: 'ready', rememberedId: null, session: true })
      else {
        same.session = true
        // The remembered login is preferred; while it is unavailable the page's own login answers.
        if (same.status !== 'ready') Object.assign(same, { status: 'ready', pods })
      }
    }
    return out
  }

  ready(): Account[] {
    return this.list().filter((a) => a.status === 'ready')
  }

  get(webId: string): Account | undefined {
    return this.list().find((a) => a.webId === webId)
  }

  active(): Account | null {
    const ready = this.ready()
    const want = localStorage.getItem(ACTIVE_KEY)
    return ready.find((a) => a.webId === want) ?? ready.find((a) => a.session) ?? ready[0] ?? null
  }

  setActive(webId: string): void {
    localStorage.setItem(ACTIVE_KEY, webId)
    this.changed()
  }

  accountFor(url: string): Account | null {
    return resolveAccount(url, this.list(), store.config.podLocations, this.active()?.webId ?? null)
  }

  fetch: Fetch = (input, init) => {
    const a = init?.credentials === 'omit' ? null : this.accountFor(requestUrl(input))
    return a ? this.send(a, input, init) : this.plain(input, init)
  }

  fetchFor(webId: string): Fetch {
    return async (input, init) => {
      const url = requestUrl(input)
      const a = this.get(webId)
      if (a && mayServe(url, a, store.config.podLocations)) return this.send(a, input, init)
      if (READ.has(methodOf(input, init))) return this.plain(input, init)
      throw new Error(!a || a.status !== 'ready' ? `${webId} is not logged in` : `${url} is not in a pod assigned to ${webId}. Assign it under Accounts first.`)
    }
  }

  /** The page's own session fetch, limited to that session's pods (replaces session.authFetch). */
  sessionFetch: Fetch = (input, init) => {
    const s = this.session
    const a = s && this.get(s.webId)
    return a && mayServe(requestUrl(input), a, store.config.podLocations) ? this.deps!.sessionFetch(input, init) : this.fetch(input, init)
  }

  private plain(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return this.deps ? this.deps.plain(input, init) : fetch(input, init)
  }

  private send(a: Account, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const r = this.remembered.find((x) => x.id === a.rememberedId)
    return r?.status === 'ready' ? this.viaApp(r.id, input, init) : this.deps!.sessionFetch(input, init)
  }

  private async viaApp(id: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const req = new Request(input, init)
    req.signal?.throwIfAborted?.()
    const headers: [string, string][] = []
    req.headers.forEach((v, k) => headers.push([k, v]))
    const body = READ.has(req.method) ? null : await req.arrayBuffer()
    const call = invoke<ProxyPayload>('accounts_fetch', { id, url: req.url, method: req.method, headers, bodyBase64: body?.byteLength ? toBase64(body) : null })
      .catch((e) => { throw new TypeError(String(e)) })
    const aborted = new Promise<never>((_, reject) => {
      req.signal?.addEventListener('abort', () => reject(req.signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true })
    })
    const res = responseFromPayload(await Promise.race([call, aborted]))
    res.headers.delete('x-data-kitchen-proxied')
    return res
  }

  // ---- logins ----------------------------------------------------------------

  /** Silent login of everything remembered on this Mac. Resolves when all answered. */
  async start(): Promise<void> {
    if (!inTauri) return
    await backend.on<RememberedLogin[]>('accounts-changed', (l) => this.setRemembered(l))
    this.setRemembered(await invoke<RememberedLogin[]>('accounts_start'))
  }

  /** Called by solid.ts when the page's own session changes. */
  setSession(webId: string | null, issuer: string | null): void {
    if (webId === (this.session?.webId ?? null) && (!webId || (issuer ?? '') === this.session?.issuer)) return
    this.session = webId ? { webId, issuer: issuer ?? '', storages: [] } : null
    this.changed()
    if (!webId) return
    this.deps?.storagesOf(webId).then((storages) => {
      if (this.session?.webId !== webId || !storages.length) return
      this.session = { ...this.session, storages }
      this.changed()
    }).catch(() => { /* profile without storages: the WebID's own pod is still covered */ })
  }

  probe(issuer: string): Promise<{ supported: boolean; reason: string | null }> {
    if (!inTauri) return Promise.resolve({ supported: false, reason: 'Remembering a login needs the desktop app.' })
    return invoke('accounts_probe', { issuer })
  }

  /** The password goes straight to Rust, is used once and is not kept anywhere. */
  async remember(issuer: string, email: string, password: string, webId: string | null): Promise<RememberResult> {
    return this.remembered_(await invoke<RememberResult>('accounts_remember', { issuer, email, password, webId }))
  }

  async rememberPick(flow: string, webId: string): Promise<RememberResult> {
    return this.remembered_(await invoke<RememberResult>('accounts_remember_pick', { flow, webId }))
  }

  private async remembered_(r: RememberResult): Promise<RememberResult> {
    if (r.status === 'remembered') await this.refresh()
    return r
  }

  async forget(id: string, password: string | null, localOnly = false): Promise<ForgetResult> {
    const r = await invoke<ForgetResult>('accounts_forget', { id, password, localOnly })
    await this.refresh()
    return r
  }

  async signIn(id: string): Promise<void> {
    await invoke('accounts_sign_in', { id })
    await this.refresh()
  }

  /** Try accounts whose provider was not reachable again. */
  async retryUnreachable(): Promise<void> {
    await Promise.all(this.remembered.filter((r) => r.status === 'unreachable').map((r) => this.signIn(r.id).catch(() => { /* next time */ })))
  }

  async signOut(id: string): Promise<void> {
    await invoke('accounts_sign_out', { id })
    await this.refresh()
  }

  private async refresh(): Promise<void> {
    this.setRemembered(await invoke<RememberedLogin[]>('accounts_list'))
  }

  private setRemembered(l: RememberedLogin[]): void {
    this.remembered = l
    this.changed()
  }

  // ---- pod locations ---------------------------------------------------------

  /**
   * Decide who answers a pod. A remembered login only accepts a pod on another server after the
   * user confirmed it in a system dialog (Rust asks), so this can throw "not allowed".
   */
  async assign(uri: string, account: string | undefined): Promise<void> {
    const prefix = podPrefix(uri)
    const before = store.config.podLocations.find((l) => l.uri === prefix)?.account
    const id = this.remembered.find((r) => r.webId === account)?.id
    const beforeId = before !== account && this.remembered.find((r) => r.webId === before)?.id
    if (beforeId) await invoke('accounts_remove_pod', { id: beforeId, url: prefix })
    if (id) {
      await invoke('accounts_add_pod', { id, url: prefix })
    }
    if (id || beforeId) await this.refresh()
    store.setConfig((c) => {
      const known = c.podLocations.some((l) => l.uri === prefix)
      const list = known ? c.podLocations : [...c.podLocations, { uri: prefix, name: podName(prefix) }]
      return { ...c, podLocations: list.map((l) => (l.uri === prefix ? { uri: l.uri, name: l.name, ...(account ? { account } : {}) } : l)) }
    })
    this.changed()
  }

  /** Remove a pod from the list, and with it any account's permission that came from here. */
  async removeLocation(uri: string): Promise<void> {
    const loc = store.config.podLocations.find((l) => l.uri === uri)
    const id = this.remembered.find((r) => r.webId === loc?.account)?.id
    if (id) {
      await invoke('accounts_remove_pod', { id, url: uri })
      await this.refresh()
    }
    store.setConfig((c) => ({ ...c, podLocations: c.podLocations.filter((l) => l.uri !== uri) }))
    this.changed()
  }

  /** All known pods: the user's list in order, then the accounts' own pods and the embedded one. */
  pods(): KnownPod[] {
    const out: KnownPod[] = store.config.podLocations.map((l) => ({ uri: l.uri, name: l.name, saved: true, account: this.accountFor(l.uri) }))
    const add = (uri: string, name: string) => {
      if (!out.some((p) => p.uri === uri)) out.push({ uri, name, saved: false, account: this.accountFor(uri) })
    }
    if (store.pod?.state === 'running' && store.pod.podUrl) add(podPrefix(store.pod.podUrl), 'Local pod')
    for (const a of this.ready()) for (const p of a.pods) if (p !== store.pod?.baseUrl && p !== `${store.pod?.baseUrl}/`) add(p, podName(p))
    return out
  }

  explicit(url: string): string | null {
    return explicitFor(url, store.config.podLocations)?.account ?? null
  }

  // ---- "remember this login?" offer ------------------------------------------

  declined(issuer: string): boolean {
    try { return JSON.parse(localStorage.getItem(DECLINED_KEY) ?? '[]').includes(issuer) } catch { return false }
  }

  decline(issuer: string): void {
    let l: string[] = []
    try { l = JSON.parse(localStorage.getItem(DECLINED_KEY) ?? '[]') } catch { /* start over */ }
    localStorage.setItem(DECLINED_KEY, JSON.stringify([...new Set([...l, issuer])]))
    this.changed()
  }

  // ---- change propagation ----------------------------------------------------

  private changed(): void {
    const ready = this.ready()
    const active = this.active()?.webId ?? null
    const lost = [...this.lastPods].filter(([w]) => !ready.some((a) => a.webId === w)).flatMap(([, pods]) => pods)
    const activeChanged = active !== this.lastActive
    this.lastActive = active
    this.lastPods = new Map(ready.map((a) => [a.webId, a.pods]))
    store.setAuth({ webId: active, issuer: this.active()?.issuer ?? null })
    this.deps?.onChange({ active: activeChanged, lost })
    this.subs.forEach((f) => f())
  }
}

export const accounts = new Accounts()

// Singleton (see store.ts): reload instead of running two instances.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())
