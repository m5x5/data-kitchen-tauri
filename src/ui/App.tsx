import { useEffect, useRef, useState } from 'preact/hooks'
import { blurReset } from './addressSync'
import {
  ArrowLeft, ArrowRight, ArrowUp, RotateCw, House, Star, Plus, X, Database, LogIn, User, Settings,
  CircleAlert, Lock, Bookmark as BookmarkIcon, ExternalLink, Info, KeyRound,
} from 'lucide-preact'
import { store, useStore } from '../store'
import { tabs } from '../tabs'
import { addBookmark, isBookmarked, NO_OWNER } from '../core/config'
import { contractUri, isInternal } from '../core/uri'
import { backend } from '../backend'
import { stopWaitingForLogin } from '../solid'
import { LoginDialog } from './LoginDialog'
import { PodPanel, PodDot } from './PodPanel'
import { AccountMenu } from './AccountMenu'
import { AccountsLayer } from '../features/accounts/AccountsLayer'
import { PluginBar } from '../features/plugins/PluginBar'
import { Banner as BannerBox, Button, IconButton, Pill, Spinner, Tab, cn } from './kit'

function useTabs() {
  const [, force] = useState(0)
  useEffect(() => { const off = tabs.subscribe(() => force((x) => x + 1)); force((x) => x + 1); return off }, []) // see useStore
  return tabs
}

export function focusAddressBar() {
  const el = document.getElementById('dk-address') as HTMLInputElement | null
  el?.focus()
  el?.select()
}

function TabStrip() {
  const t = useTabs()
  const [drag, setDrag] = useState<number | null>(null)
  return (
    <div class="flex h-9.5 items-end border-b border-border bg-chrome pr-2 pl-19.5" data-tauri-drag-region>
      <div class="flex h-full min-w-0 flex-1 items-end gap-0.5" role="tablist" data-tauri-drag-region>
        {t.tabs.map((tab, i) => (
          <Tab
            key={tab.id}
            active={i === t.active}
            class="dk-tab"
            title={tab.history.current ?? ''}
            draggable
            onDragStart={() => setDrag(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => { if (drag !== null) t.move(drag, i); setDrag(null) }}
            onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); t.close(i) } }}
            onClick={() => t.select(i)}
          >
            {tab.loading ? <Spinner size={13} /> : tab.error ? <CircleAlert size={13} class="text-bad" /> : null}
            <span class="flex-1 truncate text-[12.5px]">{tab.title}</span>
            <button
              type="button"
              class={cn('grid size-5 place-items-center rounded-[5px] opacity-0 group-hover:opacity-70 hover:!opacity-100 hover:bg-active', i === t.active && 'opacity-70')}
              aria-label="Close tab"
              onClick={(e) => { e.stopPropagation(); t.close(i) }}
            ><X size={13} /></button>
          </Tab>
        ))}
        <IconButton label="New tab" title="New tab (⌘T)" class="dk-newtab ml-1 self-end" onClick={() => { t.open(); setTimeout(focusAddressBar, 0) }}><Plus size={16} /></IconButton>
      </div>
    </div>
  )
}

function AddressBar() {
  const s = useStore()
  const t = useTabs()
  const cur = t.current?.history.current ?? ''
  const shown = isInternal(cur) && cur === 'kitchen:start' ? '' : cur
  const [value, setValue] = useState(shown)
  const [err, setErr] = useState<string | null>(null)
  const focused = useRef(false)
  const shownNow = useRef(shown)
  shownNow.current = shown
  useEffect(() => { if (!focused.current) setValue(shown) }, [shown, t.active])
  const resetAfterBlur = blurReset(() => shownNow.current, setValue, () => focused.current)
  const submit = (e: Event) => {
    e.preventDefault()
    // Read the field itself: a paste or autofill followed by a quick Enter is not in `value` yet.
    const typed = (document.getElementById('dk-address') as HTMLInputElement | null)?.value ?? value
    const msg = t.go(typed)
    setErr(msg)
    if (!msg) (document.getElementById('dk-address') as HTMLInputElement)?.blur()
  }
  const local = s.localBase
  return (
    <form
      class={cn(
        'dk-address relative flex h-7.5 min-w-30 flex-1 items-center gap-1.5 rounded-lg border bg-input px-2.5 focus-within:border-accent focus-within:ring-3 focus-within:ring-ring',
        err ? 'border-bad' : 'border-border',
      )}
      onSubmit={submit}
    >
      {cur.startsWith('https:') ? <Lock size={13} class="text-muted" /> : <Database size={13} class="text-muted" />}
      <input
        class="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-muted"
        id="dk-address"
        value={value}
        spellcheck={false}
        autocomplete="off"
        placeholder="Address, ./ for the local pod, / for your pod, @foaf:Person …"
        onFocus={(e) => { focused.current = true; (e.target as HTMLInputElement).select() }}
        onBlur={() => { focused.current = false; resetAfterBlur() }}
        onInput={(e) => { setValue((e.target as HTMLInputElement).value); setErr(null) }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setValue(shown); setErr(null); (e.target as HTMLInputElement).blur() } }}
        title={local && cur.startsWith(local) ? contractUri(cur, local) : cur}
      />
      {err && <span class="absolute top-8.5 left-0 z-30 max-w-130 rounded-md bg-bad px-2.5 py-1.5 text-sm text-white shadow-pop" role="alert">{err}</span>}
    </form>
  )
}

function Toolbar() {
  const s = useStore()
  const t = useTabs()
  const tab = t.current
  const cur = tab?.history.current ?? ''
  const marked = cur && !isInternal(cur) && isBookmarked(s.config.bookmarks, cur, s.full)
  return (
    <div class="flex h-11 items-center gap-1.5 border-b border-border bg-chrome-2 px-2.5">
      <div class="flex items-center gap-0.5">
        <IconButton label="Back" title="Back (⌘[)" disabled={!tab?.history.canBack && !tab?.nav?.canBack} onClick={() => t.back()}><ArrowLeft size={17} /></IconButton>
        <IconButton label="Forward" title="Forward (⌘])" disabled={!tab?.history.canForward && !tab?.nav?.canForward} onClick={() => t.forward()}><ArrowRight size={17} /></IconButton>
        <IconButton label="Up" title="Enclosing folder (⌘↑)" disabled={!cur || isInternal(cur)} onClick={() => t.up()}><ArrowUp size={17} /></IconButton>
        <IconButton label="Reload" title="Reload (⌘R)" onClick={() => t.reload()}>{tab?.loading ? <Spinner size={16} /> : <RotateCw size={16} />}</IconButton>
        <IconButton label="Home" title={`Home: ${s.config.home}`} onClick={() => t.go(s.config.home)}><House size={17} /></IconButton>
      </div>
      <AddressBar />
      <IconButton
        label={marked ? 'Bookmarked' : 'Bookmark this page'}
        title={marked ? 'Bookmarked' : 'Bookmark this page (⌘D)'}
        class={marked ? 'text-accent' : undefined}
        disabled={!cur || isInternal(cur)}
        onClick={() => bookmarkCurrent()}
      ><Star size={16} fill={marked ? 'currentColor' : 'none'} /></IconButton>
      <div class="flex items-center gap-1.5">
        <PodDot />
        {s.auth.webId ? (
          <Pill class="dk-account-btn" onClick={() => s.setUi({ accountOpen: !s.ui.accountOpen, podPanelOpen: false })} title={s.auth.webId}>
            <User size={15} /><span class="truncate">{shortWebId(s.auth.webId)}</span>
          </Pill>
        ) : (
          <Button variant="primary" size="toolbar" class="dk-login-btn" disabled={s.auth.busy} onClick={() => s.setUi({ loginOpen: true })}>
            {s.auth.busy ? <Spinner /> : <LogIn size={14} />}<span>Log in</span>
          </Button>
        )}
        <IconButton label="Settings" title="Settings (⌘,)" onClick={() => openPage('kitchen:settings')}><Settings size={17} /></IconButton>
      </div>
    </div>
  )
}

function BookmarksBar() {
  const s = useStore()
  if (!s.config.bookmarks.length) return null
  return (
    <nav class="dk-bookmarks-bar flex gap-1 overflow-hidden border-b border-border bg-chrome-2 px-2.5 py-1" aria-label="Bookmarks">
      {s.config.bookmarks.slice(0, 14).map((b) => (
        <Button key={b.id} variant="ghost" size="sm" class="text-fg" title={b.uri} onClick={(e) => (e.metaKey ? tabs.open(b.uri, { background: true }) : tabs.go(b.uri))}>
          <BookmarkIcon size={12} class="text-muted" />{b.label}
        </Button>
      ))}
    </nav>
  )
}

function Banner() {
  const s = useStore()
  const t = useTabs()
  const tab = t.current
  const pod = s.pod
  const msgs: preact.JSX.Element[] = []
  if (tab?.error) {
    const st = tab.error.status
    msgs.push(
      <BannerBox key="err" tone="error" icon={<CircleAlert size={15} />} actions={<>
        {st === 401 && !s.auth.webId && <Button size="sm" onClick={() => s.setUi({ loginOpen: true })}>Log in</Button>}
        {tab.history.current && !isInternal(tab.history.current) && (
          <Button size="sm" variant="ghost" onClick={() => backend.openExternal(tab.history.current!)}><ExternalLink size={13} />Open in browser</Button>
        )}
      </>}>{st ? <b>{st}</b> : null} {tab.error.message}</BannerBox>,
    )
  }
  if (pod && pod.mirrorFailures > 0) {
    msgs.push(
      <BannerBox key="mirror" tone="warn" icon={<CircleAlert size={15} />} actions={<Button size="sm" onClick={() => s.setUi({ podPanelOpen: true })}>Details</Button>}>
        The local pod could not save {pod.mirrorFailures} change{pod.mirrorFailures > 1 ? 's' : ''} to disk. They will be lost when it restarts. Check free disk space and the log.
      </BannerBox>,
    )
  }
  if (s.auth.slow) {
    msgs.push(
      <BannerBox key="slow-login" tone="warn" icon={<KeyRound size={15} />} actions={<Button size="sm" class="dk-stop-waiting" onClick={() => stopWaitingForLogin()}>Stop waiting</Button>}>
        The login is taking long. macOS may be asking for access to your keychain: look for its dialog and allow Data Kitchen to use the “WebCrypto Master Key”.
      </BannerBox>,
    )
  }
  const cur = tab?.history.current ?? ''
  if (pod?.state === 'running' && pod.podUrl && cur.startsWith(pod.podUrl) && pod.ownerWebId === NO_OWNER) {
    msgs.push(
      <BannerBox key="ro" tone="info" icon={<Info size={15} />} actions={<Button size="sm" onClick={() => tabs.open('kitchen:settings')}>Settings</Button>}>
        Local pod: read-only, it has no owner yet. Enter your WebID under Settings → Local pod to write to it.
      </BannerBox>,
    )
  } else if (pod?.state === 'running' && pod.podUrl && cur.startsWith(pod.podUrl) && s.auth.webId !== pod.ownerWebId) {
    msgs.push(
      <BannerBox key="ro" tone="info" icon={<Info size={15} />} actions={!s.auth.webId && <Button size="sm" onClick={() => s.setUi({ loginOpen: true })}>Log in</Button>}>
          {s.auth.webId
            ? <>The local pod belongs to <code>{shortWebId(pod.ownerWebId)}</code>; you are logged in as <code>{shortWebId(s.auth.webId)}</code>, so you can only read its public parts.</>
            : <>Local pod: read-only until you log in as its owner (<code>{shortWebId(pod.ownerWebId)}</code>).</>}
      </BannerBox>,
    )
  }
  return msgs.length ? <div class="flex flex-col">{msgs}</div> : null
}

function Toasts() {
  const s = useStore()
  return (
    <div class="fixed right-4 bottom-4 z-70 flex flex-col gap-2" aria-live="polite">
      {s.ui.toasts.map((t) => (
        <div key={t.id} data-kind={t.kind} class={cn('max-w-105 rounded-[10px] px-3.5 py-2.5 text-base shadow-pop', t.kind === 'error' ? 'bg-bad text-white' : t.kind === 'success' ? 'bg-ok text-white' : 'bg-fg text-bg')}>{t.text}</div>
      ))}
    </div>
  )
}

export function shortWebId(webId: string | null | undefined): string {
  if (!webId) return ''
  try {
    const u = new URL(webId)
    const segs = u.pathname.split('/').filter(Boolean)
    const user = segs.length > 2 ? segs[segs.length - 3] : segs[0]
    return user ? `${user} @ ${u.hostname.split('.')[0]}` : u.hostname
  } catch {
    return webId
  }
}

export function openPage(uri: string) {
  const i = tabs.tabs.findIndex((t) => t.history.current === uri)
  if (i !== -1) tabs.select(i)
  else if (tabs.current?.history.current === 'kitchen:start') tabs.go(uri)
  else tabs.open(uri)
}

export function bookmarkCurrent() {
  const tab = tabs.current
  const uri = tab?.history.current
  if (!uri || isInternal(uri)) return
  if (isBookmarked(store.config.bookmarks, uri, store.full)) {
    openPage('kitchen:bookmarks')
    return
  }
  store.setConfig({ bookmarks: addBookmark(store.config.bookmarks, uri, tab!.title) })
  store.toast('success', `Bookmarked “${tab!.title}”`)
}

export function App() {
  const s = useStore()
  return (
    <>
      <TabStrip />
      <Toolbar />
      <BookmarksBar />
      <PluginBar />
      <Banner />
      <AccountsLayer />
      {s.ui.loginOpen && <LoginDialog />}
      {s.ui.podPanelOpen && <PodPanel />}
      {s.ui.accountOpen && <AccountMenu />}
      <Toasts />
    </>
  )
}
