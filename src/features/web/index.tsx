/**
 * Ordinary web pages in a tab. The page itself is a native view made by src-tauri/src/web.rs, laid
 * over the empty area this component keeps free; it shares nothing with the app (own cookies and
 * storage, no app commands).
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, CircleAlert, Database, Download, ExternalLink, Globe, RotateCw, ShieldCheck, Trash2, X } from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { expandUri, shortTitle } from '../../core/uri'
import { store, useStore } from '../../store'
import { tabs, type Tab } from '../../tabs'
import { Banner, Button, ErrorText, IconButton, Input, Muted, Page, PageTitle, Section, Spinner } from '../../ui/kit'
import { defineFeature, type PageProps } from '../types'
import { openWebPage } from './open'
import { parseWebUri, sameRect, toPoints, webUri, type Rect } from './model'

interface WebState { url: string | null; title: string; loading: boolean; progress: number; canGoBack: boolean; canGoForward: boolean; error: string | null; blocked: string | null }
interface WebRequest { id: string; kind: 'new-tab' | 'download' | 'external'; url: string }

const call = (cmd: string, args: Record<string, unknown>) => backend.invoke(cmd, args).catch((e) => console.warn('[data-kitchen]', cmd, e))
const downloads = new Map<string, (url: string) => void>()

/** Something of the app is open above the page area: native views would cover it, so they hide. */
const overlayOpen = () => !!document.querySelector('#dk-chrome [role="dialog"], #dk-chrome [role="menu"], #dk-chrome form [role="alert"], #dk-overlay [role="dialog"], #dk-overlay [role="menu"]')

function readAddress(input: string): { url: string } | { error: string } {
  const r = expandUri(input, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
  if (!r.ok) return { error: r.error }
  if (!/^https?:/.test(r.uri)) return { error: 'Only http and https addresses are web pages.' }
  return { url: r.uri }
}

function WebPage({ tab }: PageProps) {
  const url = parseWebUri(tab.history.current ?? '')
  return url ? <WebView key={tab.id} tab={tab} wanted={url} /> : <AskAddress tab={tab} />
}

function AskAddress({ tab }: { tab: Tab }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <Page>
      <PageTitle><Globe size={24} />Web page</PageTitle>
      <Muted>Opens an ordinary web page in this tab. It has its own cookies and logins and cannot reach the app, your Solid session, this computer or your local network. An address in your local network opens when you enter it here.</Muted>
      <form class="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); const r = readAddress(value); if ('error' in r) setError(r.error); else tabs.go(webUri(r.url), tab) }}>
        <Input mono id="dk-web-open" class="flex-1" aria-label="Web address" placeholder="https://…" value={value} onInput={(e) => { setValue((e.target as HTMLInputElement).value); setError(null) }} />
        <Button type="submit" variant="primary">Open</Button>
      </form>
      {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
    </Page>
  )
}

function WebView({ tab, wanted }: { tab: Tab; wanted: string }) {
  useStore()
  const area = useRef<HTMLDivElement>(null)
  const [st, setSt] = useState<WebState | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [download, setDownload] = useState<string | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null) // the note about a blocked address, per page and address
  const shownUrl = useRef(wanted)
  const id = tab.id
  const nav = (action: string, url?: string) => { setDownload(null); setFailed(null); return backend.invoke('web_nav', { id, action, url }).catch((e) => setFailed(String(e))) }
  const error = failed ?? st?.error ?? null
  const hasError = useRef(false)
  hasError.current = !!error

  // The native view exists as long as this component, and follows its area.
  useEffect(() => {
    if (!inTauri) return
    let last: Rect | null = null
    let lastVisible: boolean | null = null
    let alive = true
    const rect = (): Rect => { const b = area.current!.getBoundingClientRect(); return toPoints({ x: b.x, y: b.y, width: b.width, height: b.height }, store.config.textZoom) }
    const place = () => {
      if (!alive || !area.current) return
      const visible = tabs.current === tab && !overlayOpen() && !hasError.current
      const r = rect()
      if (visible === lastVisible && (sameRect(last, r) || !visible)) return
      last = r; lastVisible = visible
      call('web_layout', { id, rect: r, visible })
    }
    const opened = backend.invoke('web_open', { id, url: wanted, rect: tabs.current === tab ? rect() : { x: 0, y: 0, width: 0, height: 0 } }).catch((e) => alive && setFailed(String(e)))
    opened.then(place)
    const ro = new ResizeObserver(place)
    ro.observe(area.current!)
    const mo = new MutationObserver(place)
    for (const el of ['dk-chrome', 'dk-overlay']) { const n = document.getElementById(el); if (n) mo.observe(n, { childList: true, subtree: true }) }
    window.addEventListener('resize', place)
    const offTabs = tabs.subscribe(place)
    downloads.set(id, setDownload)
    const poll = async () => {
      if (tabs.current !== tab) return
      const s = (await backend.invoke<WebState | null>('web_state', { id }).catch(() => null))
      if (!alive || !s) return
      setSt((old) => (JSON.stringify(old) === JSON.stringify(s) ? old : s))
      place()
    }
    const timer = setInterval(poll, 350)
    return () => {
      alive = false
      clearInterval(timer)
      ro.disconnect(); mo.disconnect(); offTabs()
      window.removeEventListener('resize', place)
      downloads.delete(id)
      tab.nav = null
      opened.finally(() => call('web_close', { id }))
    }
  }, [])

  // A new address in the same tab (typed in the address bar, a bookmark).
  useEffect(() => {
    if (wanted !== shownUrl.current) { shownUrl.current = wanted; nav('go', wanted) }
  }, [wanted])

  // Title, address and Back/Forward of the tab follow the page.
  useEffect(() => {
    if (st?.url && /^https?:/.test(st.url) && st.url !== shownUrl.current && !st.loading) {
      shownUrl.current = st.url
      tab.history.replace(webUri(st.url))
    }
    tab.nav = { canBack: !!st?.canGoBack, canForward: !!st?.canGoForward, back: () => nav('back'), forward: () => nav('forward'), reload: () => nav('reload', shownUrl.current) }
    tab.title = st?.title || shortTitle(st?.url ?? wanted)
    tab.loading = !!st?.loading
    tabs.emit()
  }, [st, wanted])

  const cur = st?.url ?? wanted
  const blocked = st?.blocked && dismissed !== cur + ' ' + st.blocked ? st.blocked : null
  const submit = (e: Event) => {
    e.preventDefault()
    const r = readAddress(typed ?? cur)
    if ('error' in r) return store.toast('error', r.error)
    setTyped(null)
    nav('go', r.url)
  }
  return (
    <div class="absolute inset-0 flex flex-col bg-bg">
      <form class="dk-web-bar flex items-center gap-1 border-b border-border bg-chrome-2 px-2.5 py-1" onSubmit={submit}>
        <IconButton size="icon-sm" label="Back in this page" disabled={!st?.canGoBack} onClick={() => nav('back')}><ArrowLeft size={15} /></IconButton>
        <IconButton size="icon-sm" label="Forward in this page" disabled={!st?.canGoForward} onClick={() => nav('forward')}><ArrowRight size={15} /></IconButton>
        {st?.loading
          ? <IconButton size="icon-sm" label="Stop loading" onClick={() => nav('stop')}><X size={15} /></IconButton>
          : <IconButton size="icon-sm" label="Reload this page" onClick={() => nav('reload', cur)}><RotateCw size={14} /></IconButton>}
        <Input mono class="h-6.5 flex-1" aria-label="Web address" value={typed ?? cur} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} onBlur={() => setTyped(null)} />
        {st?.loading && <Spinner />}
        <IconButton size="icon-sm" label="Show as data in the databrowser" onClick={() => tabs.go(cur, tab)}><Database size={14} /></IconButton>
        <IconButton size="icon-sm" label="Open in the default browser" onClick={() => backend.openExternal(cur)}><ExternalLink size={14} /></IconButton>
        <IconButton size="icon-sm" label="Close this page" onClick={() => tabs.close(tabs.tabs.indexOf(tab))}><X size={15} /></IconButton>
      </form>
      {download && (
        <Banner tone="info" icon={<Download size={15} />} actions={<>
          <Button size="sm" onClick={() => { backend.openExternal(download); setDownload(null) }}>Download in the default browser</Button>
          <IconButton size="icon-sm" label="Dismiss" onClick={() => setDownload(null)}><X size={14} /></IconButton>
        </>}>This link is a file: <code>{download}</code></Banner>
      )}
      {blocked && (
        <Banner tone="info" icon={<ShieldCheck size={15} />} actions={
          <IconButton size="icon-sm" label="Dismiss" onClick={() => setDismissed(cur + ' ' + blocked)}><X size={14} /></IconButton>
        }>This page tried to reach <code>{blocked}</code>, which is on this computer or in your local network, and Data Kitchen blocked it.</Banner>
      )}
      <div ref={area} class="dk-web-area relative min-h-0 flex-1">
        {!inTauri && <div class="p-6"><Muted>Web pages need the desktop app.</Muted></div>}
        {error && (
          <div class="mx-auto mt-16 flex max-w-110 flex-col items-center gap-3 text-center">
            <CircleAlert size={28} class="text-bad" />
            <b class="text-[16px] font-semibold">The page could not be opened</b>
            <Muted>{error}</Muted>
            <div class="flex gap-2">
              <Button variant="primary" onClick={() => nav('go', shownUrl.current)}>Try again</Button>
              <Button onClick={() => backend.openExternal(shownUrl.current)}><ExternalLink size={14} />Open in the default browser</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function WebSettings() {
  const [busy, setBusy] = useState(false)
  const clear = async () => {
    setBusy(true)
    try { await backend.invoke('web_clear_data'); store.toast('success', 'Cookies, logins and caches of web pages were deleted.') } catch (e) { store.toast('error', String(e)) }
    setBusy(false)
  }
  return (
    <Section title="Web pages" id="web">
      <Muted>Web pages opened in a tab keep their own cookies and logins, separate from your Solid login.</Muted>
      <Button class="mt-2" disabled={busy || !inTauri} onClick={clear}><Trash2 size={14} />Delete website data</Button>
    </Section>
  )
}

export default defineFeature({
  id: 'web',
  title: 'Web page',
  icon: Globe,
  page: WebPage,
  settings: WebSettings,
  menu: { label: 'Open Web Page…' },
  order: 30,
  init: () => {
    if (!inTauri) return
    // Views left over from before a reload of the app page.
    const mine = new Set(tabs.tabs.map((t) => t.id))
    if (!mine.size) call('web_close', {})
    backend.on<WebRequest>('web-request', (r) => {
      if (r.kind === 'new-tab') openWebPage(r.url)
      else if (r.kind === 'external') backend.openExternal(r.url)
      else downloads.get(r.id)?.(r.url)
    })
  },
})
