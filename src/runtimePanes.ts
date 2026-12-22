/** Loads the configured runtime panes into mashlib's registry and redraws the current tab if one applies. */
import { loadPanes, orderForSubject, type PaneModule } from './core/panes'
import { mash } from './solid'
import { store } from './store'
import { tabs } from './tabs'

interface Report { loaded: string[]; failed: { url: string; error: string }[]; pending: number }
let report: Report | null = null
const attempted = new Set<string>()

export function paneReport(): Report | null {
  return report
}

function applies(p: PaneModule, uri: string): boolean {
  try {
    return !!p.label(mash.$rdf.sym(uri), mash.outliner().context || {})
  } catch {
    return false
  }
}

export async function loadRuntimePanes(): Promise<void> {
  if (!store.config.panes.enabled) return
  const urls = store.config.panes.urls.filter((u) => !attempted.has(u))
  if (!urls.length) return
  urls.forEach((u) => attempted.add(u))
  report = report ?? { loaded: [], failed: [], pending: 0 }
  const cur = tabs.current?.history.current ?? null
  const { first, rest } = orderForSubject(urls, cur)
  const registry = mash.panes
  const run = async (batch: string[]) => {
    if (!batch.length) return []
    report!.pending += batch.length
    store.emit()
    const r = await loadPanes(batch, registry)
    report!.pending -= batch.length
    report!.loaded.push(...r.added.map((p) => p.name))
    report!.failed.push(...r.failed)
    r.failed.forEach((f) => console.warn('[panes] skipped', f.url, f.error))
    // A failed address is tried again on the next load (e.g. after the list changes or a restart
    // of the pod that serves it); duplicates and loaded panes are not.
    r.failed.forEach((f) => attempted.delete(f.url))
    store.emit()
    return r.added
  }
  const redrawIfApplies = (added: PaneModule[]) => {
    const t = tabs.current
    const uri = t?.history.current
    if (t && uri && !uri.startsWith('kitchen:') && added.some((p) => applies(p, uri))) tabs.show(t, uri)
  }
  redrawIfApplies(await run(first))
  await new Promise((r) => ((window as any).requestIdleCallback || setTimeout)(r, { timeout: 1500 }))
  redrawIfApplies(await run(rest))
}
