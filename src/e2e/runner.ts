/**
 * E2E scenario runner (only loaded when the app runs with DK_E2E=<scenario.json>).
 * Executes steps in the real WKWebView, keeps progress in the Rust side across page loads
 * (login navigates away and back), and reports through e2e_finish (which exits the app).
 */
import { invoke } from '@tauri-apps/api/core'
import { store } from '../store'
import { tabs } from '../tabs'
import { mash, login, logout } from '../solid'
import { backend } from '../backend'
import { isBookmarked, addBookmark, removeBookmark } from '../core/config'

type Step = Record<string, any> & { do: string }
interface Result { step: number; do: string; ok: boolean; ms: number; detail?: string; note?: string }
interface Progress { step: number; results: Result[]; startedAt?: number }

let state: { scenario: { name: string; steps: Step[] }; progress: Progress; idp: { issuer: string } | null } | null = null

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))


/** Patch fetch so requests to the TEST IdP go through Rust (which trusts the test CA). */
export async function prepare(): Promise<void> {
  state = await invoke('e2e_state')
  // "onSlowLogin": "stop" — when the slow-login notice appears (before the steps run: the app is
  // still starting), record it and press "Stop waiting". Checked by the "expectSlowNotice" step.
  if ((state?.scenario as any)?.onSlowLogin === 'stop') {
    let seen = false
    store.subscribe(() => {
      if (seen || !store.auth.slow) return
      seen = true
      setTimeout(() => {
        const shown = !!document.querySelector('.dk-stop-waiting') && /keychain/i.test(document.body.innerText)
        ;(window as any).__dkE2eSlowNotice = shown
        log(`slow-login notice ${shown ? 'shown' : 'MISSING'}; pressing Stop waiting`)
        invoke('e2e_screenshot', { name: `${state!.scenario.name}-slow-login` }).catch(() => {})
        ;(document.querySelector('.dk-stop-waiting') as HTMLElement | null)?.click()
      }, 600)
    })
  }
  // Boot trace (main.tsx) and errors go to the result log.
  const log = (line: string) => invoke('e2e_log', { line: line.slice(0, 1200) }).catch(() => {})
  ;(window as any).dkLog = (...a: unknown[]) => log('trace: ' + a.map(String).join(' '))
  const e0 = console.error.bind(console)
  console.error = (...a: unknown[]) => {
    log('console.error: ' + a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(' '))
    e0(...a)
  }
  // Test runs must never contact a real pod or login provider (*.ts.net), not even
  // anonymously. Every such request is recorded (across reloads) and fails the scenario, unless
  // the scenario is a manual one with "allowRealPod": true.
  const forbidden = (u: string) => { try { return /(^|\.)ts\.net$/i.test(new URL(u).hostname) } catch { return false } }
  const note = (kind: string, u: string) => {
    if (!forbidden(u)) return
    const l: string[] = JSON.parse(sessionStorage.getItem('dk.e2e.forbidden') ?? '[]')
    l.push(`${kind} ${u}`)
    sessionStorage.setItem('dk.e2e.forbidden', JSON.stringify(l.slice(-50)))
    log(`REAL-POD REQUEST (${kind}): ${u}`)
  }
  const fetch1 = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    note('fetch', typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url)
    return fetch1(input, init)
  }
  const proxy0 = backend.proxyFetch
  backend.proxyFetch = (url, method, accept) => { note('proxy', url); return proxy0(url, method, accept) }
  const reach0 = backend.issuerReachable
  backend.issuerReachable = (issuer) => { note('issuer probe', issuer); return reach0(issuer) }
  // Session database (IndexedDB) opens, to see a stall there.
  const open0 = indexedDB.open.bind(indexedDB)
  indexedDB.open = (name: string, version?: number) => {
    const r = open0(name, version)
    const t0 = Date.now()
    r.addEventListener('success', () => log(`idb open ${name} ok ${Date.now() - t0} ms`))
    r.addEventListener('error', () => log(`idb open ${name} error ${r.error}`))
    r.addEventListener('blocked', () => log(`idb open ${name} BLOCKED`))
    return r
  }
  // Record failed requests and unhandled rejections in the result log.
  const w = console.warn.bind(console)
  console.warn = (...a: unknown[]) => {
    if (/^\[data-kitchen\]|^checkUser failed/.test(String(a[0]))) invoke('e2e_log', { line: a.map((x) => (x instanceof Error ? `${x.name}: ${x.message} ${x.stack ?? ''}` : String(x))).join(' ').slice(0, 1200) }).catch(() => {})
    w(...a)
  }
  // Name every failed request, whichever code path sent it.
  const f0 = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    f0(input, init).catch((e) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
      invoke('e2e_log', { line: `window.fetch failed: ${init?.method ?? 'GET'} ${u} hdrs=${JSON.stringify([...new Headers(init?.headers as HeadersInit).keys()])} ${String(e)}` }).catch(() => {})
      throw e
    })
  window.addEventListener('unhandledrejection', (e) => {
    const why = (e as PromiseRejectionEvent).reason
    invoke('e2e_log', { line: 'unhandled rejection: ' + String(why).slice(0, 300) + ' ' + String(why?.stack ?? '').slice(0, 600) }).catch(() => {})
  })
  // Requests to the test IdP are relayed through Rust by a script that runs before any page script
  // (E2e::early_script in src-tauri/src/e2e.rs): mashlib starts handling the login redirect as soon
  // as it loads, before this module.
  if (state?.idp && !(window as any).__dkE2eIdpOrigin) invoke('e2e_log', { line: 'early IdP relay script missing' }).catch(() => {})
}

function deepText(root: Element | ShadowRoot): string {
  let t = ''
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) t += n.textContent + ' '
    if ((n as Element).shadowRoot) walk((n as Element).shadowRoot!)
    n.childNodes.forEach(walk)
  }
  walk(root)
  return t.replace(/\s+/g, ' ')
}

function deepQuery(root: Element | Document | ShadowRoot, sel: string): Element | null {
  const found = root.querySelector(sel)
  if (found) return found
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.shadowRoot) {
      const f = deepQuery(el.shadowRoot, sel)
      if (f) return f
    }
  }
  return null
}

async function until<T>(fn: () => T | Promise<T>, timeout = 15000, what = 'condition'): Promise<T> {
  const t0 = Date.now()
  let last: unknown
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out after ${timeout} ms waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

const view = () => tabs.current?.wrap ?? document.body
const authFetch = (url: string, init?: RequestInit) => mash.kb.fetcher._fetch(url, init) as Promise<Response>

async function exec(s: Step): Promise<string | void> {
  switch (s.do) {
    case 'navigate': {
      const err = tabs.go(s.uri)
      if (err) throw new Error(err)
      await until(() => !tabs.current?.loading, s.timeout ?? 20000, 'page load')
      return tabs.current?.history.current ?? ''
    }
    case 'waitFor': {
      await until(() => (s.selector ? deepQuery(view(), s.selector) : true) && (s.text ? deepText(view()).includes(s.text) : true), s.timeout ?? 15000, s.selector ?? `text "${s.text}"`)
      return
    }
    case 'expectText': {
      await until(() => deepText(view()).includes(s.text), s.timeout ?? 8000, `text "${s.text}"`)
      return
    }
    case 'expectNoText': {
      await sleep(s.wait ?? 500)
      if (deepText(view()).includes(s.text)) throw new Error(`unexpected text "${s.text}"`)
      return
    }
    case 'expectError': {
      await until(() => !tabs.current?.loading, 15000, 'load')
      const e = tabs.current?.error
      if (s.status === null) { if (e) throw new Error(`unexpected error ${e.status} ${e.message}`); return 'no error' }
      if (!e || (s.status && e.status !== s.status)) throw new Error(`expected error ${s.status}, got ${e ? e.status + ' ' + e.message : 'none'}`)
      return `${e.status} ${e.message}`
    }
    case 'podRunning': {
      await until(() => store.pod?.state === 'running', s.timeout ?? 20000, 'pod running')
      return `${store.pod!.podUrl} ready in ${store.pod!.readyMs} ms`
    }
    case 'expectLoggedIn': {
      await until(() => !store.auth.busy, 10000, 'auth')
      const w = store.auth.webId
      if (s.webId === null) { if (w) throw new Error(`still logged in as ${w}`); return 'logged out' }
      if (!w || (s.webId && w !== s.webId)) throw new Error(`expected WebID ${s.webId ?? '(any)'}, got ${w}${store.auth.error ? ` (auth error: ${store.auth.error})` : ''}`)
      if (s.ui) await until(() => document.querySelector('.dk-account-btn'), 3000, 'account button')
      return w
    }
    case 'login': {
      // Progress was saved by the caller with step+1: the page navigates away now.
      await login(s.issuer ?? state!.idp!.issuer)
      await sleep(60000)
      throw new Error('still here 60 s after starting the login')
    }
    case 'reloadDuringRestore': {
      // Progress was saved with step+1; the reloaded page continues with the next step.
      sessionStorage.setItem('dk.e2e.abortRestore', '1')
      if (s.slowMs) sessionStorage.setItem('dk.e2e.slowRestore', String(s.slowMs))
      await store.flush()
      location.reload()
      await sleep(60000)
      throw new Error('still here 60 s after reloading')
    }
    case 'externalLogin': {
      // Real IdP: the Rust side screenshots its login page and ends the run. Nothing is typed there.
      await login(s.issuer)
      await sleep(60000)
      throw new Error('still here 60 s after starting the login')
    }
    case 'logout': {
      await logout()
      await sleep(30000)
      return
    }
    case 'fetch': {
      const init: RequestInit = { method: s.method ?? 'GET', headers: s.contentType ? { 'Content-Type': s.contentType } : {}, body: s.body }
      const r = await authFetch(s.url.startsWith('./') ? store.localBase + s.url.slice(2) : s.url, init)
      const want: number[] = Array.isArray(s.expect) ? s.expect : [s.expect ?? 200]
      if (!want.includes(r.status)) throw new Error(`${init.method} ${s.url} → ${r.status}, expected ${want.join('/')}`)
      if (s.bodyIncludes) {
        const t = await r.text()
        if (!t.includes(s.bodyIncludes)) throw new Error(`body lacks "${s.bodyIncludes}"`)
      }
      return `${init.method} ${s.url} → ${r.status}`
    }
    case 'expectProxied': {
      const rf = (window as any).dk?.routedFetch
      if (!rf?.proxiedOrigins.has(s.origin)) throw new Error(`${s.origin} was not loaded through the Rust fallback (proxied: ${[...(rf?.proxiedOrigins ?? [])].join(', ')})`)
      return `proxied requests: ${rf.stats.proxied}`
    }
    case 'newTab': tabs.open(s.uri ?? 'kitchen:start'); await until(() => !tabs.current?.loading, 20000, 'tab load'); return `${tabs.tabs.length} tabs`
    case 'closeTab': tabs.close(s.index ?? tabs.active); return `${tabs.tabs.length} tabs`
    case 'selectTab': tabs.select(s.index); return
    case 'back': tabs.back(); await until(() => !tabs.current?.loading, 15000, 'load'); return tabs.current?.history.current ?? ''
    case 'forward': tabs.forward(); await until(() => !tabs.current?.loading, 15000, 'load'); return tabs.current?.history.current ?? ''
    case 'reload': tabs.reload(); await until(() => !tabs.current?.loading, 15000, 'load'); return
    case 'expectSlowNotice': {
      if (!(window as any).__dkE2eSlowNotice) throw new Error('the slow-login notice was not shown')
      return 'shown, then "Stop waiting" pressed'
    }
    case 'expectTabTitles': {
      const bad = tabs.tabs
        .map((t, i) => ({ i, uri: t.history.current, title: t.title }))
        .filter((t) => !t.uri || (t.title === 'New Tab' && t.uri !== 'kitchen:start'))
      if (bad.length) throw new Error('tabs without a title or address: ' + JSON.stringify(bad))
      return tabs.tabs.map((t) => `${t.title} <${t.history.current}>`).join(' | ')
    }
    case 'expectTabs': {
      if (s.count !== undefined && tabs.tabs.length !== s.count) throw new Error(`expected ${s.count} tabs, have ${tabs.tabs.length}`)
      if (s.current && tabs.current?.history.current !== s.current) throw new Error(`active tab shows ${tabs.current?.history.current}, expected ${s.current}`)
      if (s.uris) {
        const have = tabs.tabs.map((t) => t.history.current)
        if (JSON.stringify(have) !== JSON.stringify(s.uris)) throw new Error(`tabs ${JSON.stringify(have)}, expected ${JSON.stringify(s.uris)}`)
      }
      return tabs.tabs.map((t) => t.history.current).join(' | ')
    }
    case 'expectHistory': {
      const h = tabs.current!.history
      if (s.canBack !== undefined && h.canBack !== s.canBack) throw new Error(`canBack ${h.canBack}`)
      if (s.canForward !== undefined && h.canForward !== s.canForward) throw new Error(`canForward ${h.canForward}`)
      return h.entries.join(' → ')
    }
    case 'addBookmark': store.setConfig({ bookmarks: addBookmark(store.config.bookmarks, s.uri, s.label) }); await store.flush(); return
    case 'removeBookmark': store.setConfig({ bookmarks: removeBookmark(store.config.bookmarks, store.config.bookmarks.find((b) => b.uri === s.uri)?.id ?? '') }); await store.flush(); return
    case 'expectBookmark': {
      const has = isBookmarked(store.config.bookmarks, s.uri)
      if (has !== (s.present ?? true)) throw new Error(`bookmark ${s.uri} present=${has}`)
      if (s.menu !== false && (s.present ?? true)) await until(() => document.querySelector(`.dk-bookmarks-bar [title="${CSS.escape(s.uri)}"]`), 3000, 'bookmark in bar')
      return
    }
    case 'setConfig': store.setConfig((c) => ({ ...c, ...s.patch, panes: { ...c.panes, ...(s.patch?.panes ?? {}) }, pod: { ...c.pod, ...(s.patch?.pod ?? {}) } })); await store.flush(); return
    case 'click': {
      const el = await until(() => deepQuery(document, s.selector) as HTMLElement | null, s.timeout ?? 8000, s.selector)
      el!.click()
      return
    }
    case 'typeAddress': {
      const input = document.getElementById('dk-address') as HTMLInputElement
      input.focus()
      input.value = s.text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form!.requestSubmit()
      await sleep(100)
      await until(() => !tabs.current?.loading, 20000, 'load')
      return tabs.current?.history.current ?? ''
    }
    case 'expectAddressBar': {
      // The bar must keep showing the address after it lost focus (it fell back to the old one).
      await sleep(s.wait ?? 500)
      const v = (document.getElementById('dk-address') as HTMLInputElement).value
      if (v !== s.value) throw new Error(`address bar shows ${JSON.stringify(v)}, expected ${JSON.stringify(s.value)}`)
      return v
    }
    case 'expectLoadNotices': {
      // How often the native load watchdog showed its keychain notice (src-tauri/src/loadguard.rs).
      const st: any = await invoke('e2e_state')
      if (st?.loadNotices !== s.count) throw new Error(`load notices: ${st?.loadNotices}, expected ${s.count}`)
      const nav = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type
      if (s.noReload && nav === 'reload') throw new Error('the page was reloaded')
      return `${st.loadNotices} notice(s), navigation ${nav}`
    }
    case 'hideWindow': {
      // Hidden windows get throttled timers: the native load watchdog must not raise a false alarm.
      const notices = await invoke<number>('e2e_hide_window', { ms: s.ms ?? 20000 })
      if (notices !== 0) throw new Error(`the keychain notice was shown ${notices} time(s)`)
      return 'no notice'
    }
    case 'openLogin': store.setUi({ loginOpen: true }); await sleep(300); return
    case 'closeOverlays': store.setUi({ loginOpen: false, podPanelOpen: false, accountOpen: false }); return
    case 'podPanel': store.setUi({ podPanelOpen: s.open ?? true }); await sleep(400); return
    case 'theme': await backend.setAppearance(s.appearance); await sleep(s.wait ?? 700); return
    case 'screenshot': {
      await sleep(s.wait ?? 400)
      // A locked or sleeping display makes screencapture fail: note it, the behaviour checks go on.
      try {
        const r: any = await invoke('e2e_screenshot', { name: s.name })
        return r.path
      } catch (e) {
        if (s.required) throw e
        return `SKIPPED (no screenshot: ${String(e)})`
      }
    }
    case 'sleep': await sleep(s.ms); return
    case 'eval': {
      // eslint-disable-next-line no-new-func
      const v = await new Function('dk', `return (async () => { ${s.js} })()`)((window as any).dk)
      if (s.expect !== undefined && JSON.stringify(v) !== JSON.stringify(s.expect)) throw new Error(`eval returned ${JSON.stringify(v)}, expected ${JSON.stringify(s.expect)}`)
      return typeof v === 'string' ? v.slice(0, 300) : JSON.stringify(v)?.slice(0, 300)
    }
    case 'podRestart': store.setPod(await backend.podRestart()); return `${store.pod?.state}, pid ${store.pod?.pid}`
    case 'expectPaneLoaded': {
      await until(() => (mash.panes.list ?? []).some((p: any) => p.name === s.name), s.timeout ?? 20000, `pane ${s.name}`)
      return
    }
    default:
      throw new Error(`unknown step ${s.do}`)
  }
}

export async function run(): Promise<void> {
  if (!state) state = await invoke('e2e_state')
  const steps = state!.scenario.steps
  const progress: Progress = { step: state!.progress.step ?? 0, results: state!.progress.results ?? [], startedAt: state!.progress.startedAt ?? Date.now() }
  const loginErr = () => (window as any).__dkE2eLoginError as string | undefined
  for (let i = progress.step; i < steps.length; i++) {
    const s = steps[i]
    const t0 = Date.now()
    // Save before each step: a login (or logout reload) continues with the next one.
    await invoke('e2e_save', { progress: { ...progress, step: ['login', 'logout', 'externalLogin', 'reloadDuringRestore'].includes(s.do) ? i + 1 : i } })
    if (['login', 'logout', 'externalLogin', 'reloadDuringRestore'].includes(s.do)) progress.results.push({ step: i, do: s.do, ok: true, ms: 0, note: s.note })
    try {
      const detail = await Promise.race([
        exec(s),
        new Promise<never>((_, rej) => setInterval(() => { const e = loginErr(); if (e) rej(new Error('login interaction: ' + e)) }, 200)),
      ])
      if (!['login', 'logout', 'externalLogin', 'reloadDuringRestore'].includes(s.do)) progress.results.push({ step: i, do: s.do, ok: true, ms: Date.now() - t0, detail: detail ?? undefined, note: s.note })
    } catch (e) {
      const r: Result = { step: i, do: s.do, ok: false, ms: Date.now() - t0, detail: String((e as Error)?.message ?? e), note: s.note }
      if (['login', 'logout', 'externalLogin', 'reloadDuringRestore'].includes(s.do)) progress.results[progress.results.length - 1] = r
      else progress.results.push(r)
      if (!s.optional) {
        try { await invoke('e2e_screenshot', { name: `${state!.scenario.name}-failure` }) } catch { /* ignore */ }
        return finish(progress, false)
      }
    }
    await invoke('e2e_save', { progress: { ...progress, step: i + 1 } })
  }
  return finish(progress, true)
}

async function finish(progress: Progress, ok: boolean) {
  const failed = progress.results.filter((r) => !r.ok && !state!.scenario.steps[r.step]?.optional)
  const realPod: string[] = JSON.parse(sessionStorage.getItem('dk.e2e.forbidden') ?? '[]')
  if (realPod.length && !(state!.scenario as any).allowRealPod) {
    progress.results.push({ step: state!.scenario.steps.length, do: 'noRealPodRequests', ok: false, ms: 0, detail: realPod.slice(0, 5).join(' | ') })
    failed.push(progress.results[progress.results.length - 1])
  }
  await invoke('e2e_finish', {
    result: {
      scenario: state!.scenario.name,
      ok: ok && failed.length === 0,
      passed: progress.results.filter((r) => r.ok).length,
      failed: progress.results.filter((r) => !r.ok).length,
      total: state!.scenario.steps.length,
      ms: Date.now() - (progress.startedAt ?? Date.now()),
      results: progress.results,
      proxied: [...((window as any).dk?.routedFetch?.proxiedOrigins ?? [])],
    },
  })
}
