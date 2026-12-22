/**
 * Feature registry. Every src/features/<name>/index.tsx default-exports a Feature (see types.ts);
 * this module collects them, registers their pages as kitchen:<id> addresses, builds the native
 * Tools menu and routes its clicks. Adding a feature = adding a folder.
 */
import type { Feature } from './types'
import type { FetchRoute } from '../core/fetchRouter'
import { registerInternalPage } from '../core/uri'

const ID = /^[a-z][a-z0-9-]{0,39}$/
const byId = new Map<string, Feature>()

export function registerFeature(f: Feature): void {
  if (!ID.test(f.id)) throw new Error(`Feature id "${f.id}" must match ${ID}`)
  if (byId.has(f.id)) throw new Error(`Feature "${f.id}" is registered twice`)
  byId.set(f.id, f)
  if (f.page) registerInternalPage(f.id, f.id === 'start' ? 'New Tab' : f.title)
}

export function features(): Feature[] {
  return [...byId.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title))
}

export function feature(id: string): Feature | undefined {
  return byId.get(id)
}

/** Pages keyed by id, for the tab manager. */
export function featurePages(): Record<string, NonNullable<Feature['page']>> {
  const out: Record<string, NonNullable<Feature['page']>> = {}
  for (const f of byId.values()) if (f.page) out[f.id] = f.page
  return out
}

/** Entries for the native Tools menu (non-builtin features with a page or a menu action). */
export function toolsMenuItems(): { id: string; label: string; accelerator?: string }[] {
  return features()
    .filter((f) => !f.builtin && (f.menu || f.page))
    .map((f) => ({ id: f.id, label: f.menu?.label ?? f.title, accelerator: f.menu?.accelerator }))
}

/** Handle a "feature:<id>" menu event. Returns false if it is not one. */
export function runFeatureMenu(menuId: string, openPage: (uri: string) => void): boolean {
  if (!menuId.startsWith('feature:')) return false
  const f = byId.get(menuId.slice('feature:'.length))
  if (!f) return true
  if (f.menu?.run) f.menu.run()
  else if (f.page) openPage(`kitchen:${f.id}`)
  return true
}

/**
 * Features left out of a build: `VITE_DK_OFF_FEATURES=archive,news pnpm build` (comma-separated ids).
 * For shipping a build while a feature's tests are still red. vite.config.ts leaves the feature's entry out of the bundle.
 */
export function switchedOff(env: string | undefined = (import.meta as any).env?.VITE_DK_OFF_FEATURES): Set<string> {
  return new Set((env ?? '').split(',').map((x) => x.trim()).filter(Boolean))
}

/**
 * The switched-off list as a literal in the built bundle. src-tauri/build.rs reads it from dist/ and
 * puts it into the binary, where scripts/package-release.sh checks it (2.1.0: transfer must be off).
 */
export const BUILD_OFF = `dk-build-off-features=[${(import.meta as any).env?.VITE_DK_OFF_FEATURES ?? ''}]`

/** Load every feature folder (eager, bundled). Called once by main.tsx. */
export function loadFeatures(): Feature[] {
  const mods = import.meta.glob<{ default: Feature }>('./*/index.tsx', { eager: true })
  const off = switchedOff()
  ;(globalThis as any).__dkBuildOff = BUILD_OFF
  for (const [path, mod] of Object.entries(mods)) {
    if (!mod.default) throw new Error(`${path} has no default export`)
    if (off.has(mod.default.id)) continue
    if (!byId.has(mod.default.id)) registerFeature(mod.default)
  }
  return features()
}

/** Install every feature's fetch routes into the routed fetch. Errors are logged, not fatal. */
export function installFeatureRoutes(router: { addRoute: (r: FetchRoute) => () => void }, log: (m: string) => void = console.error): void {
  for (const f of features()) {
    for (const r of f.fetchRoutes ?? []) {
      try {
        router.addRoute({ ...r, id: `${f.id}:${r.id}` })
      } catch (e) {
        log(`feature ${f.id}: ${(e as Error).message}`)
      }
    }
  }
}

/** For tests. */
export function _resetFeatures(): void {
  byId.clear()
}
