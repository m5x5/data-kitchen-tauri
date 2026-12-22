/**
 * What happens when a menu entry is opened. Links are web pages outside the app; components run only
 * when this app has its own bundled counterpart; commands only when they are on the allow list.
 */
import { DK, fragOf, ROOT, SOL } from './rdf'
import { COMMANDS, paramUri } from './files'
import type { Entry } from './model'

export type Target =
  | { do: 'web'; url: string; browser: boolean }
  | { do: 'command'; key: CommandKey }
  | { do: 'page'; uri: string }
  | { do: 'solidos'; app: string; doc: string }
  | { do: 'menu'; iri: string }
  | { do: 'login' }
  | { do: 'none'; reason: string; missing?: boolean }

/** The commands a ui:Command may name. Nothing is loaded or run from the RDF itself. */
export const COMMAND_KEYS = ['toggleTheme', 'cycleFontSize', 'restartApp'] as const
export type CommandKey = (typeof COMMAND_KEYS)[number]

/** SolidOS apps: folder under solidos-apps/ → what mashlib opens. */
export const SOLIDOS_APPS = ['contacts', 'chat', 'meetings', 'notes', 'tasks'] as const

const OMP = ROOT + 'node_modules/open-media-player/dist/'
const PLUGINS = DK + 'plugins/'

export const param = (e: Pick<Entry, 'params'>, name: string): string | undefined => e.params.find(([k]) => k === name)?.[1]

/**
 * Data Kitchen's components and the features of this app that do their work (first existing id wins).
 * `null`: not a feature page, handled in resolve().
 */
export function featuresFor(e: Entry): string[] | null {
  const url = (e.url ?? '').split('?')[0]
  if (url === SOL + 'web/sol-weather.js') return ['weather']
  if (url === SOL + 'web/sol-time.js') return ['clock']
  if (url === SOL + 'web/sol-calendar.js' || (url === SOL + 'web/sol-button.js' && param(e, 'data-handler') === 'sol-calendar')) return ['calendar']
  if (url === SOL + 'web/sol-search.js') return ['search']
  if (url === SOL + 'web/sol-feed.js') return ['news']
  if (url === OMP + 'omp-images.esm.js') return ['images']
  if (url === OMP + 'ia-player.esm.js') {
    const ns = param(e, 'storage-ns') ?? ''
    return ns === 'movies' ? ['movies', 'media'] : ns === 'spoken-word' ? ['spoken-word', 'spoken', 'media'] : ['music', 'media']
  }
  if (url === PLUGINS + 'podz/dk-podz.js') return ['pods', 'pod-browser', 'files']
  if (url === PLUGINS + 'solidos/dk-dokieli.js') return ['dokieli']
  return null
}

const httpUrl = (u: string): URL | null => {
  try {
    const x = new URL(u)
    return (x.protocol === 'https:' || x.protocol === 'http:') && !x.username && !x.password ? x : null
  } catch { return null }
}

/** Parameters of a link go into its address, except the ones that only steer the display. */
const DISPLAY_PARAMS = new Set(['id', 'class', 'title', 'label', 'region', 'defer', 'trusted', 'inline', 'if-logged-in', 'requires-write', 'aria-label', 'data-handler', 'data-settings-skip'])

export function resolve(e: Entry, hasFeature: (id: string) => boolean): Target {
  if (e.kind === 'menu') return { do: 'menu', iri: e.iri }
  if (!e.url) return { do: 'none', reason: 'This entry has no address (schema:url).' }

  if (e.kind === 'link') {
    const u = httpUrl(e.url)
    if (!u || u.origin === new URL(ROOT).origin) return { do: 'none', reason: 'Only http and https addresses can be opened.' }
    for (const [k, v] of e.params) if (!DISPLAY_PARAMS.has(k)) u.searchParams.set(k, v)
    return { do: 'web', url: e.params.some(([k]) => !DISPLAY_PARAMS.has(k)) ? u.href : e.url, browser: e.region === 'Window' }
  }

  if (e.kind === 'command') {
    const key = fragOf(e.url)
    if (e.url.startsWith(COMMANDS + '#') && (COMMAND_KEYS as readonly string[]).includes(key)) return { do: 'command', key: key as CommandKey }
    return { do: 'none', reason: `“${key || e.url}” is not a command of this app. Only ${COMMAND_KEYS.join(', ')} are allowed.` }
  }

  if (e.kind === 'component') {
    if (!e.url.startsWith(ROOT)) {
      return { do: 'none', reason: `This plugin wants to run code from ${httpUrl(e.url)?.host ?? 'an unknown address'} inside the app, where it could use your login and your pod. Data Kitchen runs only components that are bundled with it.` }
    }
    const ids = featuresFor(e)
    if (ids) {
      const id = ids.find(hasFeature)
      return id ? { do: 'page', uri: `kitchen:${id}` } : { do: 'none', missing: true, reason: 'This part of Data Kitchen is not built into this version yet.' }
    }
    const url = e.url
    const src = param(e, 'source') ?? ''
    if (url === SOL + 'web/sol-login.js') return { do: 'login' }
    if (url === SOL + 'web/sol-dropdown-button.js' && src) return { do: 'menu', iri: paramUri(src) }
    if (url === SOL + 'web/sol-include.js' || url === SOL + 'web/sol-button.js') {
      const file = src ? paramUri(src) : ''
      const pages: Record<string, string> = { 'pages/customize.html': 'customize', 'pages/choose-plugins.html': 'customize', 'pages/settings.html': 'settings', 'pages/home.html': 'start', 'help/dk.html': 'help', 'help/dk-owner.html': 'help' }
      let id = file.startsWith(DK) ? pages[file.slice(DK.length)] : undefined
      if (id === 'start' && hasFeature('home')) id = 'home'
      return id && hasFeature(id) ? { do: 'page', uri: `kitchen:${id}` } : { do: 'none', reason: 'This entry shows an HTML file of the original Data Kitchen that this app does not have.' }
    }
    if (url === PLUGINS + 'solidos/dk-solidos.js') {
      const abs = httpUrl(src)
      const app = /\/solidos-apps\/([a-z]+)\//.exec(src)?.[1]
      if (app && (SOLIDOS_APPS as readonly string[]).includes(app)) return { do: 'solidos', app, doc: abs ? src : './' + src.replace(/^\/dk-pod\//, '') }
      return { do: 'page', uri: abs ? src : './' }
    }
    return { do: 'none', reason: 'This component is not part of this app. Data Kitchen runs only components that are bundled with it.' }
  }
  return { do: 'none', reason: 'This entry is not a ui:Link, ui:Component or ui:Command.' }
}
