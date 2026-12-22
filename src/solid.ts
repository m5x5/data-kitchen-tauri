/**
 * Glue to SolidOS (mashlib, loaded as a global bundle): store, outliner, authentication and
 * fetch routing.
 */
import { backend, inTauri } from './backend'
import { createRoutedFetch, responseFromPayload, type RoutedFetch } from './core/fetchRouter'
import { discover, type Triple } from './core/issuer'
import { isInside } from './features/accounts/routing'
import { finishRestore as finishRestoreWith, HAD_SESSION } from './core/restore'
import { waitWithSlowHint } from './core/authwait'
import { store } from './store'
import { accounts } from './features/accounts/accounts'

export const mash = {
  get panes() { return window.panes },
  get UI() { return window.UI },
  get $rdf() { return window.$rdf },
  get logic() { return window.SolidLogic },
  get kb() { return window.SolidLogic.solidLogicSingleton.store },
  get session() { return window.SolidLogic.authSession },
  outliner(): any { return window.panes.getOutliner(document) },
}

export function mashlibLoaded(): boolean {
  return !!(window.panes && window.$rdf && window.SolidLogic)
}

let routed: RoutedFetch | null = null

/** Wrap the rdflib fetcher's fetch: session fetch first, Rust fallback for CORS failures. */
export function installFetchRouting(): RoutedFetch {
  const fetcher = mash.kb.fetcher
  attachAccounts()
  const primary = accounts.fetch
  routed = createRoutedFetch({
    primary: (input, init) =>
      primary(input, init).catch((e: unknown) => {
        // Name the request: mashlib only reports "Fetcher: TypeError: … Load failed".
        console.warn('[data-kitchen] fetch failed', init?.method ?? 'GET', typeof input === 'string' ? input : (input as Request).url, String(e))
        throw e
      }),
    proxy: async (url, init) => responseFromPayload(await backend.proxyFetch(url, init.method, init.accept)),
    plain: (input, init) => window.fetch(input, init),
    enabled: () => inTauri && store.config.corsFallback,
    // Feature fetch routes may never take these over.
    protectedOrigins: () => [
      ...(store.pod?.baseUrl ? [store.pod.baseUrl] : []),
      ...store.config.pod.trustedIssuers,
      ...store.config.issuers.map((i) => i.uri),
      ...accounts.list().map((a) => a.issuer).filter(Boolean),
      ...(store.config.lastIssuer ? [store.config.lastIssuer] : []),
    ],
    hasLogin: (url) => !!accounts.accountFor(url),
    log: (m) => console.info('[data-kitchen]', m),
  })
  fetcher._fetch = routed
  // rdflib's own proxy mechanism must not interfere.
  if (mash.$rdf.Fetcher) mash.$rdf.Fetcher.crossSiteProxyTemplate = undefined
  window.dk = Object.assign(window.dk || {}, { routedFetch: routed, accounts })
  return routed
}

export function routedFetch(): (u: string, init?: RequestInit) => Promise<Response> {
  return routed ?? ((u, i) => fetch(u, i))
}

/** Parse RDF with rdflib for issuer discovery. */
export function parseTriples(text: string, base: string, contentType: string): Triple[] {
  const $rdf = mash.$rdf
  const g = $rdf.graph()
  $rdf.parse(text, g, base, contentType)
  return g.statements.map((s: any) => ({ subject: s.subject.value, predicate: s.predicate.value, object: s.object.value }))
}

export function discoverLogin(input: string) {
  return discover(input, { fetch: routedFetch(), parse: parseTriples })
}

function currentWebId(): string | null {
  const s = mash.session
  return (s?.webId || s?.info?.webId) ?? null
}

/**
 * solid-logic attaches the page session's token to every address it fetches. From here on a login
 * only goes to the pods of its account (features/accounts/routing.ts); the rest is anonymous.
 */
function attachAccounts(): void {
  const session = mash.session
  const authFetch = session.authFetch.bind(session)
  accounts.attach({
    sessionFetch: (input, init) => authFetch(input, init),
    plain: (input, init) => window.fetch(input, init),
    storagesOf: async (webId) => {
      const doc = webId.split('#')[0]
      const res = await window.fetch(doc, { headers: { Accept: 'text/turtle' }, credentials: 'omit' })
      if (!res.ok) return []
      return parseTriples(await res.text(), doc, 'text/turtle')
        .filter((t) => t.subject === webId && t.predicate === 'http://www.w3.org/ns/pim/space#storage')
        .map((t) => t.object)
    },
    onChange: ({ active, lost }) => refreshStore(active, lost),
  })
  session.authFetch = accounts.sessionFetch
}

/** Drop data read with a login that is gone, and what the store remembers about being refused. */
function refreshStore(activeChanged: boolean, lost: string[]): void {
  const { fetcher, updater } = mash.kb
  for (const uri of Object.keys(fetcher.requested ?? {})) {
    if (lost.some((p) => isInside(uri, p))) {
      try { fetcher.unload(mash.$rdf.sym(uri)) } catch { /* not loaded */ }
    } else if ([401, 403].includes(fetcher.requested[uri])) delete fetcher.requested[uri]
  }
  if (activeChanged) try { updater?.flagAuthorizationMetadata?.() } catch { /* ignore */ }
}

/** SolidOS asks solid-logic "who am I?" (editing, "me", new things): answer with the active account. */
function actAsActiveAccount(): void {
  const authn = mash.logic.authn
  const me = () => { const a = accounts.active(); return a ? mash.$rdf.sym(a.webId) : null }
  authn.currentUser = me
  authn.checkUser = async (cb?: (me: unknown) => unknown) => (cb ? cb(me()) : me())
}

const SESSION_ISSUER = 'dk.sessionIssuer'
function syncSession(): void {
  const webId = currentWebId()
  accounts.setSession(webId, webId ? localStorage.getItem(SESSION_ISSUER) ?? localStorage.getItem('loginIssuer') : null)
}

/** How long the start waits for the silent logins; later answers still update the app. */
const SILENT_LOGIN_WAIT_MS = 6000

let cancelAuthWait: (() => void) | null = null
/** "Stop waiting" on the slow-login notice. */
export function stopWaitingForLogin(): void {
  cancelAuthWait?.()
}

/** Handle a login redirect (?code=…) or restore a previous session (refresh token). */
export async function initAuth(): Promise<void> {
  store.setAuth({ busy: true })
  // Noted by index.html: mashlib has usually removed ?code= from the address by now.
  const hadCode = !!(window as any).__dkLoginReturn || new URL(location.href).searchParams.has('code')
  const silent = accounts.start().catch((e) => console.error('remembered logins', e))
  const trace = (m: string) => (window as any).dkLog?.('auth: ' + m)
  trace(`start (code: ${hadCode})`)
  const settle = async () => {
    try {
      await mash.logic.authn.checkUser()
      trace('checkUser done')
    } catch (e) {
      console.warn('checkUser failed', e)
      if (hadCode) store.setAuth({ error: `Login failed: ${(e as Error).message ?? e}` })
    }
    if (hadCode || location.search) history.replaceState(null, '', '/')
    trace(`webId after checkUser: ${currentWebId()}`)
    if (!currentWebId() && !hadCode) await finishRestoreWith(mash.session, localStorage)
  }
  // Storing or reading the login key can wait for a macOS keychain dialog: say so after 8 s, and
  // let the user stop waiting (the login goes on and still updates the app when it finishes).
  const wait = waitWithSlowHint(settle(), { onSlow: () => { trace('slow'); store.setAuth({ slow: true }) } })
  cancelAuthWait = wait.cancel
  const outcome = await wait.result
  cancelAuthWait = null
  store.setAuth({ slow: false })
  if (outcome.outcome === 'cancelled') {
    trace('wait cancelled')
    if (hadCode || location.search) history.replaceState(null, '', '/')
  }
  await backend.authNavigation(false)
  const webId = currentWebId()
  if (webId) localStorage.setItem(HAD_SESSION, '1')
  // The account just logged in to becomes the active one (also when the login finishes late).
  let announced = !hadCode
  const newLogin = (w: string | null) => {
    if (announced || !w) return
    announced = true
    localStorage.setItem(SESSION_ISSUER, localStorage.getItem('loginIssuer') ?? '')
    accounts.setActive(w)
    store.toast('success', `Logged in as ${w}`)
  }
  newLogin(webId)
  syncSession()
  await Promise.race([silent, new Promise((r) => setTimeout(r, SILENT_LOGIN_WAIT_MS))])
  trace('remembered logins done')
  actAsActiveAccount()
  store.setAuth({ busy: false })
  // A restore that finishes late (after checkUser gave up) still updates the UI.
  try {
    mash.session.addEventListener?.('sessionStateChange', () => {
      const w = currentWebId()
      if (w) localStorage.setItem(HAD_SESSION, '1')
      newLogin(w)
      syncSession()
      store.setAuth({ busy: false })
    })
  } catch { /* not an EventTarget */ }
  for (const ev of ['login', 'logout', 'sessionChange', 'sessionRestore', 'identityReplaced']) {
    try {
      mash.session.events.on(ev, () => { syncSession(); store.setAuth({ busy: false }) })
    } catch { /* older solid-logic */ }
  }
}

export async function login(issuer: string): Promise<void> {
  store.setAuth({ busy: true, error: null })
  try {
    localStorage.setItem('loginIssuer', issuer)
    store.setConfig({ lastIssuer: issuer })
    await store.flush()
    await backend.authNavigation(true)
    try { mash.kb.updater.flagAuthorizationMetadata() } catch { /* ignore */ }
    await mash.session.login(issuer, location.origin + '/')
  } catch (e) {
    await backend.authNavigation(false)
    store.setAuth({ busy: false, error: `Could not start the login at ${issuer}: ${(e as Error).message ?? e}` })
    throw e
  }
}

/** Log an account out (default: the active one). A remembered login stays in the Keychain. */
export async function logout(webId: string | null = store.auth.webId): Promise<void> {
  await store.flush()
  const account = webId ? accounts.get(webId) : undefined
  if (account?.rememberedId) await accounts.signOut(account.rememberedId)
  if (account && !account.session) return
  // solid-ui listens for "logout" and reloads the window.
  localStorage.removeItem(HAD_SESSION)
  localStorage.removeItem(SESSION_ISSUER)
  await mash.session.logout()
  accounts.setSession(null, null)
}

// Singleton module (app state / tab DOM / auth): a hot update would create a second instance
// while the UI keeps the old one. Reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())
