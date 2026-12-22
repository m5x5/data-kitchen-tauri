import { render } from 'preact'
import './styles.css'
import { App, bookmarkCurrent, focusAddressBar, openPage } from './ui/App'
import { featurePages, features, installFeatureRoutes, loadFeatures, runFeatureMenu, toolsMenuItems } from './features/registry'
import { backend, inTauri, type PodStatus } from './backend'
import { store } from './store'
import { tabs } from './tabs'
import { initAuth, installFetchRouting, mash, mashlibLoaded } from './solid'
import { loadRuntimePanes, paneReport } from './runtimePanes'
import { paneConfigWatcher } from './core/panes'
import { checkIssuers } from './ui/PodPanel'
import { isInternal } from './core/uri'
import { clampZoom, startPage } from './core/config'
import { refuseScriptAddresses } from './core/scriptAddresses'

if (import.meta.hot) {
  const send = (level: string, args: unknown[]) => {
    try { import.meta.hot!.send('dk:log', { level, msg: args.map((a) => (a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ').slice(0, 2000) }) } catch { /* ignore */ }
  }
  const origErr = console.error.bind(console)
  const origWarn = console.warn.bind(console)
  console.warn = (...a: unknown[]) => { if (String(a[0]).startsWith('[data-kitchen]')) send('warn', a); origWarn(...a) }
  console.error = (...a: unknown[]) => { send('error', a); origErr(...a) }
  window.addEventListener('error', (e) => send('error', [e.message, e.filename + ':' + e.lineno]))
  window.addEventListener('unhandledrejection', (e) => send('error', ['unhandled rejection:', (e as PromiseRejectionEvent).reason]))
  ;(window as any).dkLog = (...a: unknown[]) => send('info', a)
}
const trace = (m: string) => (window as any).dkLog?.(m)

function applyTheme() {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const set = () => {
    const dark = mq.matches
    document.documentElement.toggleAttribute('data-theme', dark)
    if (dark) document.documentElement.setAttribute('data-theme', 'dark')
    document.documentElement.classList.toggle('wa-dark', dark)
    window.dispatchEvent(new CustomEvent('mashlib:themechange', { detail: { theme: dark ? 'dark' : 'light' } }))
  }
  try { localStorage.removeItem('mashlib-theme') } catch { /* ignore */ }
  set()
  mq.addEventListener('change', set)
}

/** Links inside panes: stay in the app (⌘-click = new tab); non-http links go to the system. */
function interceptLinks() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return
    const a = (e.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || a.closest('#dk-chrome, #dk-overlay')) return
    const href = a.href
    if (!href || href.startsWith('javascript:') || a.hasAttribute('download')) return
    const u = new URL(href, location.href)
    if (u.origin === location.origin) return
    e.preventDefault()
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      if (e.metaKey || a.target === '_blank') tabs.open(u.href, { background: e.metaKey })
      else tabs.go(u.href)
    } else if (u.protocol === 'mailto:') {
      backend.openExternal(u.href)
    }
  })
  window.open = ((url?: string | URL) => {
    if (url) tabs.open(String(url))
    return null
  }) as typeof window.open
}

function handleMenu(id: string) {
  if (runFeatureMenu(id, openPage)) return
  const bm = id.startsWith('bookmark:') ? store.config.bookmarks.find((b) => 'bookmark:' + b.id === id) : null
  if (bm) return void tabs.go(bm.uri)
  switch (id) {
    case 'new-tab': tabs.open(); return void setTimeout(focusAddressBar, 0)
    case 'open-location': return focusAddressBar()
    case 'close-tab': return tabs.close()
    case 'reopen-tab': return tabs.reopenClosed()
    case 'back': return tabs.back()
    case 'forward': return tabs.forward()
    case 'up': return tabs.up()
    case 'reload': return tabs.reload()
    case 'home': return void tabs.go(store.config.home)
    case 'go-local': return void tabs.go('./')
    case 'go-profile': return void tabs.go(store.auth.webId ?? store.config.pod.ownerWebId)
    case 'next-tab': return tabs.cycle(1)
    case 'prev-tab': return tabs.cycle(-1)
    case 'bookmark-add': return bookmarkCurrent()
    case 'bookmarks-manage': return openPage('kitchen:bookmarks')
    case 'settings': return openPage('kitchen:settings')
    case 'help': return openPage('kitchen:help')
    case 'about': return openPage('kitchen:about')
    case 'login': return store.setUi({ loginOpen: true })
    case 'logout': return void import('./solid').then((m) => m.logout())
    case 'pod-panel': return store.setUi({ podPanelOpen: !store.ui.podPanelOpen })
    case 'copy-uri': return void navigator.clipboard?.writeText(tabs.current?.history.current ?? '')
    case 'source': {
      const u = tabs.current?.history.current
      if (u && !isInternal(u)) {
        const outl = mash.outliner()
        const src = mash.panes.byName?.('source')
        if (src) outl.GotoSubject(mash.$rdf.sym(u), true, src, true, undefined)
      }
      return
    }
    case 'zoom-in': case 'zoom-out': case 'zoom-reset': {
      // Saved, and applied to the whole window by features/appearance.
      store.setConfig({ textZoom: clampZoom(id === 'zoom-reset' ? 1 : store.config.textZoom + (id === 'zoom-in' ? 0.1 : -0.1)) })
      return
    }
  }
}

async function boot() {
  trace('boot start')
  refuseScriptAddresses()
  applyTheme()
  if (!mashlibLoaded()) {
    document.body.innerHTML = '<p style="padding:2em;font:14px system-ui">SolidOS (mashlib) did not load.</p>'
    backend.appReady().catch(() => {})
    return
  }
  window.onpopstate = null
  await store.load()
  trace('config loaded')
  if (inTauri) backend.setAppearance(store.config.appearance)
  store.info = await backend.appInfo()

  // E2E mode patches fetch for the test IdP before any login code runs.
  if (store.info.e2e) {
    const e2e = await import('./e2e/runner')
    await e2e.prepare()
  }

  const router = installFetchRouting()
  render(<App />, document.getElementById('dk-chrome')!)
  trace('chrome rendered')
  // The app answers the native watchdog (src-tauri/src/loadguard.rs) once its window is drawn. A page
  // that arrives but never gets here (frozen while macOS asks about the Keychain) gets a native notice.
  backend.appReady().catch(() => {})

  // Local pod status (started by Rust at launch). Listen first, then ask: a "running" event sent
  // between the two would otherwise be lost and the pod would look "starting" for good.
  await backend.on<PodStatus>('pod-status', (p) => {
    const was = store.pod?.state
    store.setPod(p)
    if (was !== 'running' && p.state === 'running') {
      checkIssuers()
      // Tabs that wait for "./" (restored before the pod was up) can render now.
      const t = tabs.current
      if (t?.error && t.history.current?.startsWith(p.podUrl ?? '\u0000')) tabs.reload()
    }
  })
  store.setPod(await backend.podStatus())
  backend.on<string>('menu', handleMenu)

  loadFeatures()
  installFeatureRoutes(router)
  tabs.init(document.getElementById('MainContent')!, featurePages())
  if (inTauri) backend.setFeatureMenu(toolsMenuItems()).catch((e) => console.error('Tools menu', e))
  for (const f of features()) Promise.resolve().then(() => f.init?.()).catch((e) => console.error(`feature ${f.id} init`, e))
  interceptLinks()

  // Wait briefly for the pod so restored "./" tabs resolve.
  if (store.pod?.state === 'starting' || store.pod?.state === 'stopped') {
    await new Promise<void>((resolve) => {
      const t0 = Date.now()
      const iv = setInterval(() => {
        if (store.pod?.state === 'running' || store.pod?.state === 'failed' || store.pod?.state === 'unavailable' || Date.now() - t0 > 3000) { clearInterval(iv); resolve() }
      }, 50)
    })
  }

  trace('pod ' + store.pod?.state)
  await initAuth()
  trace('auth done ' + store.auth.webId)

  const restored = store.config.restoreTabs && tabs.restore(store.state.tabs, store.state.activeTab)
  if (!restored) tabs.open(startPage(store.config, store.state))
  trace('tabs ' + tabs.tabs.length)
  setTimeout(() => {
    const r = (id: string) => { const e = document.getElementById(id); if (!e) return 'none'; const b = e.getBoundingClientRect(); return `${Math.round(b.width)}x${Math.round(b.height)}@${Math.round(b.top)}` }
    trace(`layout chrome=${r('dk-chrome')} provider=${r('dk-provider')} main=${r('MainContent')} text=${document.body.innerText.length} tab=${tabs.current?.history.current} err=${tabs.current?.error?.message ?? ''} vis=${document.visibilityState}`)
  }, 4000)

  // Keep the native Bookmarks menu in sync.
  let lastBm = ''
  const syncBm = () => {
    const items = store.config.bookmarks.map((b) => ({ id: b.id, label: b.label }))
    const key = JSON.stringify(items)
    if (key !== lastBm) { lastBm = key; backend.setBookmarksMenu(items) }
  }
  syncBm()
  const watchPanes = paneConfigWatcher(() => { loadRuntimePanes() })
  store.subscribe(() => {
    syncBm()
    watchPanes(store.config.panes)
  })
  // Close popovers on outside click
  document.addEventListener('mousedown', (e) => {
    const el = e.target as Element
    if (!el.closest('.dk-popover, .dk-pod-btn, .dk-account-btn') && (store.ui.podPanelOpen || store.ui.accountOpen)) store.setUi({ podPanelOpen: false, accountOpen: false })
  })
  watchPanes(store.config.panes)

  window.dk = Object.assign(window.dk || {}, { store, tabs, mash, paneReport })
  if (store.info.e2e) (await import('./e2e/runner')).run()
}

boot().catch((e) => {
  console.error(e)
  store.toast('error', `Start-up failed: ${e?.message ?? e}`, 20000)
  const p = document.createElement('pre')
  p.className = 'dk-ui fixed inset-x-5 top-15 z-50 whitespace-pre-wrap rounded-lg border border-bad bg-bg p-3 font-mono text-xs text-bad'
  p.textContent = `Data Kitchen could not start:\n${e?.stack ?? e}`
  document.body.appendChild(p)
  // Surface in the dev server terminal too.
  setTimeout(() => { throw e })
})
