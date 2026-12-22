/**
 * The shipped files (upstream/, copied unchanged) addressed like on Data Kitchen's server:
 * read against ROOT, dk-pod/dk/… is the app's own folder and node_modules/sol-components/… its library.
 */
import { DK, ROOT, SOL } from './rdf'

const raw = import.meta.glob<string>(['./upstream/**/*.ttl', './upstream/**/*.shacl'], { query: '?raw', import: 'default', eager: true })

export const MAIN_MENU = DK + 'ui-data/data-kitchen-main-menu.ttl'
export const MORE_MENU = DK + 'ui-data/data-kitchen-hamburger-menu.ttl'
export const CATALOG = DK + 'ui-data/data-kitchen-plugins-catalog.ttl'
export const COMMANDS = DK + 'ui-data/data-kitchen-commands.ttl'
export const UI_SHAPES = SOL + 'shapes/ui.shacl'
export const UI_VOCAB = SOL + 'data/ui-vocab.ttl'

/** The shipped text of a document, or null if it is not part of the app. */
export function shipped(uri: string): string | null {
  const path = uri.startsWith(DK) ? uri.slice(DK.length) : uri.startsWith(SOL) ? 'sol-components/' + uri.slice(SOL.length) : null
  return path === null ? null : raw[`./upstream/${path}`] ?? null
}

/** Every shipped document address (tests, manifests). */
export function shippedFiles(): string[] {
  return Object.keys(raw).map((k) => k.slice('./upstream/'.length)).map((p) => (p.startsWith('sol-components/') ? SOL + p.slice('sol-components/'.length) : DK + p))
}

/** File name of a stored document inside the app's (or the pod's) "ui" folder. */
export function storagePath(uri: string): string | null {
  return uri.startsWith(DK) ? uri.slice(DK.length) : null
}

/** Plugin parameters name files relative to the app page ("./dk-pod/dk/…") or its server ("/dk-pod/…"). */
export function paramUri(v: string): string {
  return new URL(v, ROOT).href
}
