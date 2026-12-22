/**
 * Bindings to the Rust side. Outside Tauri (plain `vite` in a browser, used for quick UI work)
 * the documents fall back to localStorage and native features report "unavailable".
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { ProxyPayload } from './core/fetchRouter'

export const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export type PodState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unavailable'

export interface PodStatus {
  state: PodState
  port: number | null
  baseUrl: string | null
  podUrl: string | null
  pid: number | null
  error: string | null
  startedAt: number | null
  readyMs: number | null
  dataDir: string
  logFile: string
  ownerWebId: string
  trustedIssuers: string[]
  mirrorFailures: number
  lastMirrorFailure: string | null
  portChangedFrom: number | null
  seeded: boolean
}

export interface AppInfo {
  version: string
  tauriVersion: string
  appOrigin: string
  dataDir: string
  logDir: string
  configDir: string
  dev: boolean
  e2e: boolean
  os: string
}

const unavailablePod: PodStatus = {
  state: 'unavailable', port: null, baseUrl: null, podUrl: null, pid: null, error: 'The embedded pod needs the desktop app',
  startedAt: null, readyMs: null, dataDir: '', logFile: '', ownerWebId: '', trustedIssuers: [], mirrorFailures: 0,
  lastMirrorFailure: null, portChangedFrom: null, seeded: false,
}

export const backend = {
  async readDoc(name: 'config' | 'state'): Promise<unknown> {
    if (!inTauri) {
      const t = localStorage.getItem('dk-doc-' + name)
      return t ? JSON.parse(t) : null
    }
    return invoke('store_read', { name })
  },
  async writeDoc(name: 'config' | 'state', value: unknown): Promise<void> {
    if (!inTauri) return void localStorage.setItem('dk-doc-' + name, JSON.stringify(value))
    await invoke('store_write', { name, value })
  },
  async appInfo(): Promise<AppInfo> {
    if (!inTauri) return { version: 'browser', tauriVersion: '-', appOrigin: location.origin, dataDir: '', logDir: '', configDir: '', dev: true, e2e: false, os: navigator.platform }
    return invoke('app_info')
  },
  podStatus: (): Promise<PodStatus> => (inTauri ? invoke('pod_status') : Promise.resolve(unavailablePod)),
  podStart: (): Promise<PodStatus> => (inTauri ? invoke('pod_start') : Promise.resolve(unavailablePod)),
  podStop: (): Promise<PodStatus> => (inTauri ? invoke('pod_stop') : Promise.resolve(unavailablePod)),
  podRestart: (): Promise<PodStatus> => (inTauri ? invoke('pod_restart') : Promise.resolve(unavailablePod)),
  podSetOwner: (webId: string): Promise<PodStatus> => invoke('pod_set_owner', { webId }),
  podLogTail: (lines = 200): Promise<string> => (inTauri ? invoke('pod_log_tail', { lines }) : Promise.resolve('')),
  issuerReachable: (issuer: string): Promise<boolean> => (inTauri ? invoke('issuer_reachable', { issuer }) : Promise.resolve(false)),
  proxyFetch: (url: string, method: string, accept?: string): Promise<ProxyPayload> => invoke('proxy_fetch', { url, method, accept }),
  authNavigation: (active: boolean): Promise<void> => (inTauri ? invoke('auth_navigation', { active }) : Promise.resolve()),
  setFeatureMenu: (items: { id: string; label: string; accelerator?: string }[]): Promise<void> => optional('set_feature_menu', { items }),
  /** Tells the Rust side the page booted (otherwise it shows a retry page after 20 s). */
  appReady: (): Promise<void> => optional('app_ready'),
  podRevealFolder: (): Promise<void> => (inTauri ? invoke('pod_reveal_folder') : Promise.resolve()),
  openExternal: (url: string): Promise<void> => (inTauri ? invoke('open_external', { url }) : (window.open(url, '_blank'), Promise.resolve())),
  setAppearance: (appearance: string): Promise<void> => (inTauri ? invoke('set_appearance', { appearance }) : Promise.resolve()),
  setBookmarksMenu: (items: { id: string; label: string }[]): Promise<void> => (inTauri ? invoke('set_bookmarks_menu', { items }) : Promise.resolve()),
  toggleDevtools: (): Promise<void> => (inTauri ? invoke('toggle_devtools') : Promise.resolve()),
  on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
    if (!inTauri) return Promise.resolve(() => {})
    return listen<T>(event, (e) => cb(e.payload))
  },
  invoke,
}

/**
 * Invoke a command that an older Rust build may not have yet (the dev window can run an older
 * binary with a newer frontend): a missing command is ignored quietly, other errors still throw.
 */
async function optional(cmd: string, args?: Record<string, unknown>): Promise<void> {
  if (!inTauri) return
  try {
    await invoke(cmd, args)
  } catch (e) {
    if (/not found/i.test(String(e))) return
    throw e
  }
}
