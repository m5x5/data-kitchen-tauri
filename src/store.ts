/** Global app state with a tiny subscribe API (used by Preact via useStore). */
import { useEffect, useReducer } from 'preact/hooks'
import { backend, type AppInfo, type PodStatus } from './backend'
import { expandUri } from './core/uri'
import { defaultConfig, defaultState, normalizeConfig, normalizeState, type AppConfig, type AppState } from './core/config'

export interface AuthInfo {
  webId: string | null
  issuer: string | null
  busy: boolean
  error: string | null
  /** The login or session restore is taking long (macOS may be showing a keychain dialog). */
  slow?: boolean
}

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  text: string
}

export interface UiState {
  loginOpen: boolean
  podPanelOpen: boolean
  accountOpen: boolean
  toasts: Toast[]
}

class Store {
  config: AppConfig = defaultConfig()
  state: AppState = defaultState()
  auth: AuthInfo = { webId: null, issuer: null, busy: true, error: null }
  pod: PodStatus | null = null
  info: AppInfo | null = null
  ui: UiState = { loginOpen: false, podPanelOpen: false, accountOpen: false, toasts: [] }
  issuerReachable: Record<string, boolean | undefined> = {}
  private subs = new Set<() => void>()
  /** Called first in flush(): puts changes that still wait for a timer into the state (tabs). */
  beforeFlush: () => void = () => {}
  private saveTimers: Record<string, ReturnType<typeof setTimeout>> = {}

  subscribe(fn: () => void): () => void {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }

  emit(): void {
    this.subs.forEach((f) => f())
  }

  async load(): Promise<void> {
    const [c, s] = await Promise.all([backend.readDoc('config').catch(() => null), backend.readDoc('state').catch(() => null)])
    this.config = normalizeConfig(c)
    this.state = normalizeState(s)
    if (c == null) await backend.writeDoc('config', this.config).catch(() => {})
    this.emit()
  }

  setConfig(patch: Partial<AppConfig> | ((c: AppConfig) => AppConfig)): void {
    this.config = typeof patch === 'function' ? patch(this.config) : { ...this.config, ...patch }
    this.emit()
    this.persist('config')
  }

  setState(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch }
    this.persist('state')
  }

  persist(name: 'config' | 'state', delay = 300): void {
    clearTimeout(this.saveTimers[name])
    this.saveTimers[name] = setTimeout(() => {
      backend.writeDoc(name, name === 'config' ? this.config : this.state).catch((e) => this.toast('error', `Could not save ${name}: ${e}`))
    }, delay)
  }

  /** Save immediately (before a login navigates the window away). */
  async flush(): Promise<void> {
    this.beforeFlush()
    clearTimeout(this.saveTimers.config)
    clearTimeout(this.saveTimers.state)
    await Promise.all([backend.writeDoc('config', this.config), backend.writeDoc('state', this.state)])
  }

  setUi(patch: Partial<UiState>): void {
    this.ui = { ...this.ui, ...patch }
    this.emit()
  }

  setAuth(patch: Partial<AuthInfo>): void {
    this.auth = { ...this.auth, ...patch }
    this.emit()
  }

  setPod(p: PodStatus): void {
    this.pod = p
    this.emit()
  }

  private toastId = 0
  toast(kind: Toast['kind'], text: string, ms = 5000): void {
    const t = { id: ++this.toastId, kind, text }
    this.setUi({ toasts: [...this.ui.toasts, t].slice(-4) })
    setTimeout(() => this.setUi({ toasts: this.ui.toasts.filter((x) => x.id !== t.id) }), ms)
  }

  /** A shortcut ("./public/") as a full address; anything that cannot be resolved stays as it is. */
  full = (uri: string): string => {
    const r = expandUri(uri, { localBase: this.localBase, remoteBase: this.config.remoteBase, home: this.config.home === uri ? null : this.config.home })
    return r.ok ? r.uri : uri
  }

  /** "./" base: the embedded pod (or the override from settings). */
  get localBase(): string | null {
    return this.config.localBaseOverride || (this.pod?.state === 'running' ? this.pod.podUrl : null)
  }
}

export const store = new Store()

export function useStore(): Store {
  const [, force] = useReducer((x: number) => x + 1, 0)
  // Effects can run late (window covered at launch): re-render once after subscribing so no earlier change is missed.
  useEffect(() => { const off = store.subscribe(() => force(0)); force(0); return off }, [])
  return store
}

// Singleton module (app state / tab DOM / auth): a hot update would create a second instance
// while the UI keeps the old one. Reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())
