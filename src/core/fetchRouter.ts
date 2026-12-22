/**
 * Fetch routing for the rdflib store.
 *
 *  - Every request goes first through the session-aware fetch (solid-logic: DPoP-bound
 *    Solid-OIDC token when logged in, plain fetch otherwise). Writes never leave that path.
 *  - A GET/HEAD that fails at the network level (CORS refusal, plain-http blocked by ATS,
 *    DNS…) is retried once through the Rust side ("proxy_fetch" command), which fetches
 *    without cookies or credentials. Origins that needed this are remembered, so later
 *    requests to them skip the doomed first attempt.
 *  - Requests carrying an Authorization header and loopback/private hosts are never proxied
 *    (the Rust side enforces the same rules).
 *  - Features can add fetch routes (e.g. a browser-side pod): a route declares the URL scopes
 *    it may serve when it is added, is asked `owns(url)` for requests inside them, and is checked
 *    before `primary`. Routes can never take the embedded pod's or a login provider's origin.
 */
export interface ProxyInit {
  method: 'GET' | 'HEAD'
  accept?: string
}

export interface RouterDeps {
  primary: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  proxy: (url: string, init: ProxyInit) => Promise<Response>
  enabled?: () => boolean
  log?: (msg: string) => void
  /**
   * Plain fetch without session credentials, for public discovery documents
   * (`/.well-known/solid`): some servers refuse the CORS preflight that the session's
   * Authorization/DPoP headers trigger on that route, although the document is public.
   */
  plain?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  /** Origins no fetch route may serve (embedded pod, login providers). Read on every request. */
  protectedOrigins?: () => Iterable<string>
  /** Does an account answer this address? Then a remembered CORS failure must not make it anonymous. */
  hasLogin?: (url: string) => boolean
}

/** A fetch route contributed by a feature. */
export interface FetchRoute {
  id: string
  /**
   * What the route may serve, fixed when it is added: an origin ("https://pod.example",
   * "zeroth://local") or an origin plus a path prefix ending in "/" ("https://pod.example/alice/").
   */
  scopes: string[]
  /** Narrower decision inside the scopes. Default: everything in scope. */
  owns?: (url: URL) => boolean
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

export interface RoutedFetch {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  proxiedOrigins: Set<string>
  stats: { direct: number; proxied: number; failed: number; routed: number }
  /** Add a route; returns a function that removes it. Throws if a scope is not allowed. */
  addRoute: (route: FetchRoute) => () => void
  routes: () => { id: string; scopes: string[] }[]
}

/** Public, unauthenticated discovery documents (Solid storage description). */
export function isPublicDiscovery(url: string, method = 'GET'): boolean {
  if (method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') return false
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.pathname === '/.well-known/solid'
  } catch {
    return false
  }
}

export const DISCOVERY_ACCEPT = 'text/turtle, application/ld+json;q=0.9, */*;q=0.1'

/** How long a failed discovery request is answered from memory instead of being sent again. */
export const DISCOVERY_FAILURE_TTL_MS = 60_000

const FORBIDDEN_ROUTE_SCHEMES = new Set(['file:', 'data:', 'blob:', 'javascript:', 'about:', 'kitchen:'])

/** Normalise a route scope; throws with a reason if it is not acceptable. */
export function parseScope(scope: string): { origin: string; prefix: string } {
  let u: URL
  try { u = new URL(scope) } catch { throw new Error(`Fetch route scope "${scope}" is not an absolute URL`) }
  if (FORBIDDEN_ROUTE_SCHEMES.has(u.protocol)) throw new Error(`Fetch route scope "${scope}": ${u.protocol} URLs cannot be routed`)
  if (u.search || u.hash || u.username || u.password) throw new Error(`Fetch route scope "${scope}" must not have a query, fragment or credentials`)
  const origin = originOf(u)
  if (!origin) throw new Error(`Fetch route scope "${scope}" has no host`)
  const path = u.pathname || '/'
  if (!path.endsWith('/')) throw new Error(`Fetch route scope "${scope}": a path prefix must end with "/"`)
  return { origin, prefix: origin + path }
}

/** Origin for http(s) and custom schemes alike ("zeroth://local" → "zeroth://local"). */
function originOf(u: URL): string {
  if (u.origin && u.origin !== 'null') return u.origin
  return u.host ? `${u.protocol}//${u.host}` : ''
}

const PRIVATE_HOST_RE = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|\[?f[cd][0-9a-f]{2}:.*|\[?fe80:.*|.*\.local)$/i

export function isPrivateHost(hostname: string): boolean {
  return PRIVATE_HOST_RE.test(hostname.replace(/^\[|\]$/g, ''))
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return (input as Request).url
}

function headerOf(input: RequestInfo | URL, init: RequestInit | undefined, name: string): string | null {
  if (init?.headers) {
    const h = new Headers(init.headers as HeadersInit)
    if (h.has(name)) return h.get(name)
  }
  if (typeof input === 'object' && !(input instanceof URL) && (input as Request).headers) {
    return (input as Request).headers.get(name)
  }
  return null
}

export function canProxy(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = (init?.method || (typeof input === 'object' && !(input instanceof URL) ? (input as Request).method : 'GET') || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  let u: URL
  try { u = new URL(urlOf(input)) } catch { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (isPrivateHost(u.hostname)) return false
  if (headerOf(input, init, 'authorization')) return false
  return true
}

export function createRoutedFetch(deps: RouterDeps): RoutedFetch {
  const proxiedOrigins = new Set<string>()
  const stats = { direct: 0, proxied: 0, failed: 0, routed: 0 }
  const enabled = deps.enabled ?? (() => true)
  const routes: { route: FetchRoute; scopes: { origin: string; prefix: string }[] }[] = []
  const isProtected = (origin: string) => {
    for (const o of deps.protectedOrigins?.() ?? []) {
      try { if (originOf(new URL(o)) === origin) return true } catch { /* ignore bad entries */ }
    }
    return false
  }

  const addRoute = (route: FetchRoute) => {
    if (!route.id || typeof route.fetch !== 'function') throw new Error('A fetch route needs an id and a fetch function')
    if (!route.scopes?.length) throw new Error(`Fetch route ${route.id} declares no scopes`)
    const scopes = route.scopes.map(parseScope)
    for (const sc of scopes) {
      if (isProtected(sc.origin)) throw new Error(`Fetch route ${route.id} may not serve ${sc.origin} (embedded pod or login provider)`)
    }
    if (routes.some((r) => r.route.id === route.id)) throw new Error(`Fetch route ${route.id} is already registered`)
    const entry = { route, scopes }
    routes.push(entry)
    deps.log?.(`fetch route ${route.id} added for ${scopes.map((x) => x.prefix).join(', ')}`)
    return () => { const i = routes.indexOf(entry); if (i !== -1) routes.splice(i, 1) }
  }

  const routeFor = (url: string): FetchRoute | null => {
    if (!routes.length) return null
    let u: URL
    try { u = new URL(url) } catch { return null }
    if (u.username || u.password) return null
    const origin = originOf(u)
    if (!origin || isProtected(origin)) return null
    const href = origin + (u.pathname || '/')
    for (const { route, scopes } of routes) {
      if (!scopes.some((sc) => sc.origin === origin && (href === sc.prefix.slice(0, -1) || href.startsWith(sc.prefix)))) continue
      try {
        if (!route.owns || route.owns(u)) return route
      } catch (e) {
        deps.log?.(`fetch route ${route.id}: owns() threw ${(e as Error)?.message ?? e}`)
      }
    }
    return null
  }

  const viaProxy = (input: RequestInfo | URL, init?: RequestInit) => {
    const method = ((init?.method || 'GET').toUpperCase() === 'HEAD' ? 'HEAD' : 'GET') as 'GET' | 'HEAD'
    const accept = headerOf(input, init, 'accept') ?? undefined
    stats.proxied++
    return deps.proxy(urlOf(input), { method, accept })
  }

  const discoveryFailed = new Map<string, { at: number; error: unknown }>()
  const discovery = async (url: string, init?: RequestInit): Promise<Response> => {
    const prev = discoveryFailed.get(url)
    if (prev && Date.now() - prev.at < DISCOVERY_FAILURE_TTL_MS) throw prev.error
    // Only CORS-safelisted headers, so the browser sends no preflight (servers answer the
    // preflight on this route with 405). rdflib's long Accept list (>128 bytes) is not safelisted.
    const h = new Headers({ accept: DISCOVERY_ACCEPT })
    try {
      const res = await deps.plain!(url, { method: init?.method ?? 'GET', headers: h, credentials: 'omit', signal: init?.signal })
      discoveryFailed.delete(url)
      stats.direct++
      return res
    } catch (e) {
      discoveryFailed.set(url, { at: Date.now(), error: e })
      stats.failed++
      throw e
    }
  }

  const routed = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routeFor(urlOf(input))
    if (route) {
      stats.routed++
      return route.fetch(input, init)
    }
    const method = init?.method || (typeof input === 'object' && !(input instanceof URL) ? (input as Request).method : 'GET') || 'GET'
    if (deps.plain && isPublicDiscovery(urlOf(input), method)) return discovery(urlOf(input), init)
    const proxyable = enabled() && canProxy(input, init)
    let origin = ''
    try { origin = new URL(urlOf(input)).origin } catch { /* not a URL */ }
    if (proxyable && proxiedOrigins.has(origin) && !deps.hasLogin?.(urlOf(input))) return viaProxy(input, init)
    try {
      const res = await deps.primary(input, init)
      stats.direct++
      return res
    } catch (err) {
      if (!proxyable) {
        stats.failed++
        throw err
      }
      deps.log?.(`fetch ${urlOf(input)} failed (${(err as Error)?.message ?? err}); retrying through the app`)
      try {
        const res = await viaProxy(input, init)
        proxiedOrigins.add(origin)
        return res
      } catch (err2) {
        stats.failed++
        deps.log?.(`proxy fetch ${urlOf(input)} failed too: ${(err2 as Error)?.message ?? err2}`)
        throw err
      }
    }
  }) as RoutedFetch
  routed.proxiedOrigins = proxiedOrigins
  routed.stats = stats
  routed.addRoute = addRoute
  routed.routes = () => routes.map((r) => ({ id: r.route.id, scopes: r.scopes.map((x) => x.prefix) }))
  return routed
}

/** Shape returned by the Rust proxy_fetch command. */
export interface ProxyPayload {
  url: string
  status: number
  statusText: string
  headers: [string, string][]
  bodyBase64: string
}

export function responseFromPayload(p: ProxyPayload): Response {
  const bin = typeof atob === 'function' ? atob(p.bodyBase64) : Buffer.from(p.bodyBase64, 'base64').toString('binary')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const nullBody = [101, 103, 204, 205, 304].includes(p.status)
  const status = p.status >= 200 && p.status <= 599 ? p.status : 502
  const headers = new Headers()
  for (const [k, v] of p.headers) {
    try { headers.append(k, v) } catch { /* invalid header name */ }
  }
  headers.set('x-data-kitchen-proxied', '1')
  const res = new Response(nullBody ? null : bytes, { status, statusText: p.statusText, headers })
  try { Object.defineProperty(res, 'url', { value: p.url }) } catch { /* ignore */ }
  try { Object.defineProperty(res, 'redirected', { value: false }) } catch { /* ignore */ }
  return res
}
