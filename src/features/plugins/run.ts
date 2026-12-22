/** Opening menu entries. */
import { backend, inTauri } from '../../backend'
import type { Appearance } from '../../core/config'
import { expandUri } from '../../core/uri'
import { routedFetch } from '../../solid'
import { store } from '../../store'
import { openPage } from '../../ui/App'
import { feature } from '../registry'
import { openWebPage } from '../web/open'
import linkStatus from './link-status.json'
import type { Entry } from './model'
import { docOf } from './rdf'
import { resolve, type CommandKey, type Target } from './resolve'

export const hasFeature = (id: string): boolean => !!feature(id)?.page
export const targetOf = (e: Entry): Target => resolve(e, hasFeature)

interface LinkState { state: string; status: number; error?: string; finalUrl?: string }
const LINKS = linkStatus as { checked: string; links: Record<string, LinkState> }
/** Set for a web app that did not answer when the shipped catalog was checked. */
export function deadLink(e: Entry): string | null {
  const s = e.kind === 'link' && e.url ? LINKS.links[e.url] : undefined
  return s?.state === 'dead' ? `Did not answer when it was checked on ${new Date(LINKS.checked).toLocaleDateString()} (${s.error === 'ENOTFOUND' ? 'the address no longer exists' : s.error ?? s.status}).` : null
}

/** A web page outside the app: in a separate web view without access to the app, or the browser. */
export function openWeb(url: string, browser = false): void {
  if (browser || !hasFeature('web') || !inTauri) void backend.openExternal(url)
  else openWebPage(url)
}

const APPEARANCES: Appearance[] = ['system', 'light', 'dark']
const SIZES = [1, 1.15, 1.3, 0.9]

const COMMANDS: Record<CommandKey, () => void> = {
  toggleTheme() {
    const next = APPEARANCES[(APPEARANCES.indexOf(store.config.appearance) + 1) % 3]
    store.setConfig({ appearance: next })
    void backend.setAppearance(next)
    store.toast('info', `Appearance: ${next}`, 1800)
  },
  cycleFontSize() {
    // config.textZoom: saved, applied to the whole window by features/appearance.
    const next = SIZES[(SIZES.findIndex((z) => Math.abs(z - store.config.textZoom) < 0.05) + 1) % SIZES.length]
    store.setConfig({ textZoom: next })
    store.toast('info', `Text size: ${Math.round(next * 100)} %`, 1800)
  },
  restartApp() {
    void store.flush().then(() => backend.invoke('app_restart')).catch((e) => store.toast('error', `Could not restart: ${e}`))
  },
}
export const runCommand = (key: CommandKey): void => COMMANDS[key]()

/** The full address of a SolidOS app's document ("./…" is the local pod). */
export function solidosUri(doc: string): string | null {
  const r = expandUri(doc, { localBase: store.localBase, remoteBase: store.config.remoteBase, home: store.config.home })
  return r.ok ? r.uri : null
}

/** Open a SolidOS app's document, or its page (create, log in) when it is not there yet. */
async function openSolidos(app: string, doc: string): Promise<void> {
  const uri = solidosUri(doc)
  if (uri) {
    try {
      const r = await routedFetch()(docOf(uri), { headers: { Accept: 'text/turtle' } })
      if (r.ok) return openPage(uri)
    } catch { /* the page explains */ }
  }
  openPage(`kitchen:solidos#${app}`)
}

/** `inBrowser`: the second choice for web apps (⌥-click, or the button in the catalog). */
export function runEntry(e: Entry, inBrowser = false): void {
  const t = targetOf(e)
  switch (t.do) {
    case 'web': return openWeb(t.url, t.browser || inBrowser)
    case 'command': return runCommand(t.key)
    case 'page': {
      if (t.uri.startsWith('./') && !store.localBase) return store.toast('error', 'The local pod is not running.')
      return openPage(t.uri.startsWith('./') ? solidosUri(t.uri)! : t.uri)
    }
    case 'solidos': return void openSolidos(t.app, t.doc)
    case 'login': return store.setUi({ loginOpen: true })
    case 'none': return store.toast('error', `${e.label}: ${t.reason}`, 9000)
    case 'menu': return
  }
}
