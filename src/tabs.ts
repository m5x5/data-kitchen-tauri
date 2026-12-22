/**
 * Tabs. All tabs share one mashlib store (one fetch cache, one login). Each tab owns a DOM
 * subtree that stays in the document while the tab is in the background, so pane state
 * (forms being edited, scroll position) survives switching. The active tab's outline element
 * carries id="OutlineView", which is where SolidOS renders when a pane navigates by itself.
 */
import { render, h, type ComponentType } from 'preact'
import { TabHistory } from './core/history'
import { addRecent, newId } from './core/config'
import { expandUri, internalPage, isInternal, parentUri, shortTitle, type InternalPage } from './core/uri'
import { mash } from './solid'
import { store } from './store'

export interface Tab {
  id: string
  history: TabHistory
  title: string
  loading: boolean
  error: { status?: number; message: string } | null
  wrap: HTMLElement
  banner: HTMLElement
  outline: HTMLElement
  page: HTMLElement
  pageKind: InternalPage | null
  request: number
  /** A page with its own navigation (a web page in a native view) handles Back, Forward and Reload first. */
  nav?: TabNav | null
}

export interface TabNav {
  canBack: boolean
  canForward: boolean
  back: () => void
  forward: () => void
  reload: () => void
}

type PageRegistry = Record<InternalPage, ComponentType<{ tab: Tab }>>

class Tabs {
  tabs: Tab[] = []
  active = 0
  closed: string[][] = []
  pages: PageRegistry = {}
  private host!: HTMLElement
  private subs = new Set<() => void>()
  private internalNav = false

  subscribe(fn: () => void) {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }
  emit() {
    this.subs.forEach((f) => f())
    this.saveSoon()
  }

  get current(): Tab | undefined {
    return this.tabs[this.active]
  }

  init(host: HTMLElement, pages: PageRegistry) {
    this.host = host
    this.pages = pages
    this.hookOutliner()
    // Not before the saved tabs are restored (none open yet): that would overwrite them.
    store.beforeFlush = () => { if (this.tabs.length) this.save() }
  }

  /** Follow navigation done by panes themselves (clicking a link in an outline). */
  private hookOutliner() {
    const outliner = mash.outliner()
    const orig = outliner.GotoSubject
    const self = this
    outliner.GotoSubject = function (subject: any, expand: any, pane: any, solo: any, referrer: any, table: any, options: any) {
      const tab = self.current
      const mainView = solo && tab && (!table || table === tab.outline || table.id === 'OutlineView')
      if (mainView && !self.internalNav && subject?.uri && tab) {
        tab.history.push(subject.uri)
        tab.error = null
        tab.banner.replaceChildren()
        self.unmountPage(tab)
        self.afterVisit(tab, subject.uri)
        self.emit()
      }
      const opts = mainView ? { preserveUrl: true, ...(options && typeof options === 'object' ? options : {}) } : options
      return orig.call(this, subject, expand, pane, solo, referrer, mainView && tab ? tab.outline : table, opts)
    }
  }

  private makeTab(entries: string[] = [], index?: number, id = newId('tab')): Tab {
    const wrap = document.createElement('div')
    wrap.className = 'dk-tab-view'
    wrap.dataset.tabId = id
    const banner = document.createElement('div')
    banner.className = 'dk-banner-slot'
    const page = document.createElement('div')
    page.className = 'dk-page-slot dk-ui'
    const outline = document.createElement('div')
    outline.className = 'outline-view dk-outline'
    outline.setAttribute('aria-label', 'Resource browser')
    wrap.append(banner, page, outline)
    this.host.appendChild(wrap)
    return { id, history: new TabHistory({ entries, index }), title: 'New Tab', loading: false, error: null, wrap, banner, outline, page, pageKind: null, request: 0 }
  }

  restore(saved: { id: string; history: { entries: string[]; index: number }; title?: string }[], active: number) {
    for (const s of saved) {
      const tab = this.makeTab(s.history.entries, s.history.index, s.id)
      // Background tabs render lazily: label them now from the saved title (or the address).
      const uri = tab.history.current
      if (uri) tab.title = s.title || shortTitle(uri)
      this.tabs.push(tab)
    }
    if (!this.tabs.length) return false
    this.select(Math.min(active, this.tabs.length - 1), true)
    return true
  }

  open(input = 'kitchen:start', { background = false } = {}): Tab | null {
    const tab = this.makeTab()
    const at = this.active + 1 <= this.tabs.length ? this.active + 1 : this.tabs.length
    this.tabs.splice(this.tabs.length ? at : 0, 0, tab)
    if (!background || this.tabs.length === 1) this.select(this.tabs.indexOf(tab))
    else tab.wrap.hidden = true
    this.go(input, tab)
    return tab
  }

  close(index = this.active) {
    const tab = this.tabs[index]
    if (!tab) return
    this.closed.push(tab.history.entries.slice(0, tab.history.index + 1))
    this.unmountPage(tab)
    tab.wrap.remove()
    this.tabs.splice(index, 1)
    if (!this.tabs.length) {
      this.open('kitchen:start')
      return
    }
    if (this.active >= this.tabs.length || index < this.active) this.active = Math.max(0, this.active - (index <= this.active ? 1 : 0))
    this.select(Math.min(this.active, this.tabs.length - 1), true)
  }

  reopenClosed() {
    const entries = this.closed.pop()
    if (!entries?.length) return
    const tab = this.makeTab(entries, entries.length - 1)
    this.tabs.push(tab)
    this.select(this.tabs.length - 1, true)
  }

  select(index: number, forceShow = false) {
    if (index < 0 || index >= this.tabs.length) return
    const prev = this.current
    if (prev) prev.outline.removeAttribute('id')
    this.active = index
    this.tabs.forEach((t, i) => (t.wrap.hidden = i !== index))
    const tab = this.tabs[index]
    tab.outline.id = 'OutlineView'
    // A restored tab renders lazily, when first shown.
    if ((forceShow || !tab.outline.childElementCount) && !tab.pageKind && !tab.outline.childElementCount && tab.history.current) {
      this.show(tab, tab.history.current)
    }
    this.emit()
  }

  move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= this.tabs.length || to >= this.tabs.length) return
    const cur = this.current
    const [t] = this.tabs.splice(from, 1)
    this.tabs.splice(to, 0, t)
    this.active = cur ? this.tabs.indexOf(cur) : 0
    this.emit()
  }

  cycle(delta: number) {
    if (this.tabs.length < 2) return
    this.select((this.active + delta + this.tabs.length) % this.tabs.length)
  }

  /** Navigate a tab to user input (shortcuts expanded). Returns an error message or null. */
  go(input: string, tab = this.current): string | null {
    if (!tab) return null
    const r = expandUri(input, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
    if (!r.ok) return r.error
    tab.history.push(r.uri)
    this.show(tab, r.uri)
    return null
  }

  back() {
    const t = this.current
    if (t?.nav?.canBack) return t.nav.back()
    const u = t?.history.back()
    if (t && u) this.show(t, u)
  }
  forward() {
    const t = this.current
    if (t?.nav?.canForward) return t.nav.forward()
    const u = t?.history.forward()
    if (t && u) this.show(t, u)
  }
  up() {
    const t = this.current
    const p = t?.history.current ? parentUri(t.history.current) : null
    if (p) this.go(p)
  }
  reload() {
    const t = this.current
    if (t?.nav) return t.nav.reload()
    if (t?.history.current) this.show(t, t.history.current, { reload: true })
  }

  private unmountPage(tab: Tab) {
    if (tab.pageKind) {
      render(null, tab.page)
      tab.pageKind = null
    }
  }

  private afterVisit(tab: Tab, uri: string) {
    tab.title = this.labelFor(uri)
    store.setState({ recent: addRecent(store.state.recent, uri, tab.title) })
  }

  labelFor(uri: string): string {
    if (isInternal(uri)) return shortTitle(uri)
    try {
      const sym = mash.$rdf.sym(uri)
      const kb = mash.kb
      const doc = sym.doc()
      if (kb.holds(undefined, undefined, undefined, doc) || kb.any(sym)) {
        const l = mash.UI.utils.label(sym)
        if (l && !/^https?:/.test(l)) return l
      }
    } catch { /* not loaded */ }
    return shortTitle(uri)
  }

  /** Render a URI into a tab (no history change). */
  async show(tab: Tab, uri: string, { reload = false } = {}) {
    const req = ++tab.request
    tab.error = null
    tab.banner.replaceChildren()
    const page = internalPage(uri)
    if (page) {
      tab.outline.replaceChildren()
      const Comp = this.pages[page]
      tab.pageKind = page
      render(Comp ? h(Comp, { tab }) : h('p', null, 'Unknown page'), tab.page)
      tab.title = shortTitle(uri)
      tab.loading = false
      this.emit()
      return
    }
    this.unmountPage(tab)
    tab.loading = true
    tab.title = this.labelFor(uri)
    this.emit()
    const $rdf = mash.$rdf
    const kb = mash.kb
    const resource = mash.logic.solidLogicSingleton.resource
    const target = new URL(uri)
    let options: any = { preserveUrl: true }
    try {
      const doc = $rdf.sym(uri).doc()
      if (reload) {
        try { kb.fetcher.unload(doc) } catch { /* ignore */ }
      }
      const res = await kb.fetcher.load(doc, reload ? { force: true } : undefined)
      if (req !== tab.request) return
      const canonical = new URL(res?.url || target.href)
      canonical.hash = target.hash
      const isContainer = resource?.isContainer?.(doc) || resource?.isContainer?.($rdf.sym(canonical.href).doc())
      if (isContainer) {
        if (!canonical.pathname.endsWith('/')) canonical.pathname += '/'
        if (canonical.href !== target.href) {
          target.href = canonical.href
          tab.history.replace(target.href)
        }
        const isRoot = resource?.isStorageRoot?.($rdf.sym(target.href))
        options = { folderView: isRoot ? 'explorer' : 'container', preserveUrl: true }
      }
    } catch (err: any) {
      if (req !== tab.request) return
      const status = err?.status ?? err?.response?.status
      tab.error = { status, message: describeLoadError(err, status) }
    }
    if (req !== tab.request) return
    this.internalNav = true
    try {
      mash.outliner().GotoSubject($rdf.sym(target.href), true, undefined, true, undefined, tab.outline, options)
    } catch (e) {
      tab.error = { message: `Could not display ${target.href}: ${(e as Error).message}` }
    } finally {
      this.internalNav = false
    }
    tab.loading = false
    this.afterVisit(tab, target.href)
    this.emit()
  }

  private saveTimer: ReturnType<typeof setTimeout> | undefined
  saveSoon() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.save(), 250)
  }
  save() {
    clearTimeout(this.saveTimer)
    store.setState({
      tabs: this.tabs.map((t) => ({ id: t.id, history: t.history.snapshot(), title: t.title })),
      activeTab: this.active,
    })
  }
}

export function describeLoadError(err: any, status?: number): string {
  if (status === 401) return 'This resource is private. Log in to see it.'
  if (status === 403) return 'Your WebID has no access to this resource.'
  if (status === 404) return 'Nothing here (404).'
  if (status === 999 || status === 0 || /network|load failed|fetch/i.test(String(err?.message ?? ''))) return 'The server could not be reached.'
  const m = String(err?.message ?? err ?? 'Unknown error')
  return m.length > 300 ? m.slice(0, 300) + '…' : m
}

export const tabs = new Tabs()

// Singleton module (app state / tab DOM / auth): a hot update would create a second instance
// while the UI keeps the old one. Reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())
