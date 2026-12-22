/**
 * Runtime panes: SolidOS panes shipped as ES module bundles (default export = pane object),
 * registered into mashlib's pane registry at run time — the same mechanism as the
 * pane-loader in a pod's databrowser.html (SolidOS/solidos#469).
 *
 * Loading remote JavaScript is a deliberate, user-configured action: nothing loads unless
 * Settings → Panes is switched on, and only the listed URLs are imported.
 */
export interface PaneModule {
  name: string
  label: (subject: unknown, context: unknown) => unknown
  render: (subject: unknown, context: unknown) => unknown
  shouldGetFocus?: (subject: unknown) => boolean
  [k: string]: unknown
}

export interface PaneRegistry {
  list: PaneModule[]
  register: (p: PaneModule) => void
}

export function isPaneModule(p: unknown): p is PaneModule {
  return !!p && typeof (p as any).name === 'string' && typeof (p as any).label === 'function' && typeof (p as any).render === 'function'
}

/** Generic folder views stay at the end so that folders with a pane of their own keep it. */
export const PINNED_LAST = ['folder2', 'folder']

export function pinLast(list: PaneModule[], names: string[] = PINNED_LAST): void {
  for (const n of names) {
    const i = list.findIndex((x) => x.name === n)
    if (i !== -1) list.push(list.splice(i, 1)[0])
  }
}

export function bundleName(url: string): string {
  return url.split('#')[0].split('?')[0].split('/').pop() || url
}

/**
 * Hints: which bundles are likely to apply to a URL path, so they load first (copied from
 * the paneHints of such a databrowser.html). Only the order of loading depends on this.
 */
export const PANE_HINTS: [RegExp, string[]][] = [
  [/^\/[^/]+\/(events\/|trips\/)?$/, ['imports-pane.js']],
  [/^\/[^/]+\/(events\/)?$/, ['today-pane.js']],
  [/\/events\/[^/]+$/, ['today-pane.js']],
  [/\/trips\/[^/]+\/(index\.ttl)?$/, ['trip-pane.js']],
  [/\.(md|markdown|mdx)$/i, ['markdown-notes-pane.js', 'mdx-pane.js', 'history-pane.js']],
  [/\/learning\/[^/]+\/(slides-[^/]+|archive)\.ttl$/, ['slides-pane.js']],
  [/\/meeting-notes\//, ['meeting-pane.js', 'meeting-series-pane.js']],
  [/\/projects\//, ['projects-pane.js', 'model3d-pane.js']],
  [/\/projects\/machines\.ttl$/, ['machines-pane.js']],
  [/\.(glb|gltf)$/i, ['model3d-pane.js']],
  [/\/annotations\//, ['annotation-pane.js', 'annotations-pane.js']],
  [/\/routines\//, ['routines-pane.js']],
  [/\.excalidraw$/i, ['excalidraw-pane.js']],
  [/\/decisions\//, ['decisions-pane.js']],
  [/\/health\/nutrition\//, ['drv-pane.js', 'ontology-pane.js']],
  [/vocab\.ttl$|\/vocab\/[^/]+\.ttl$/i, ['ontology-pane.js']],
  [/\.ujg\.jsonld$|\/journeys\//i, ['journey-pane.js', 'journey-filter-pane.js']],
  [/\.(c4|likec4)$|\/architecture\//i, ['likec4-pane.js']],
  [/\/prototypie\//, ['prototypie-pane.js', 'prototypie-space-pane.js', 'prototypie-design-pane.js']],
  [/\/profile\/card$/, ['person-card-pane-v2.js', 'my-activity-pane.js']],
  [/\/my-activity\/(index\.ttl)?$/, ['my-activity-pane.js']],
  [/\/contacts\/(.*\/)?Person\/[^/]+\/(index\.ttl)?$/, ['person-card-pane-v2.js', 'my-activity-pane.js']],
  [/\/tasks\/.*sheet-/, ['sheet-tasks-pane.js']],
  [/\/media-interests\/[^/]+\.ttl$/, ['media-interest-pane.js']],
  [/\/matrix-mirror\//, ['matrix-archive-pane.js', 'embeddings-3d-pane.js']],
  [/\/(cointracking|crypto|krypto)[^/]*\/(index\.ttl)?$/i, ['crypto-ledger-pane.js']],
  [/\/(workflows|common-tasks)\//, ['workflows-overview-pane.js']],
  [/\/briefing\/$/, ['briefing-overview-pane.js']],
  [/\/planning\/projects\.ttl$/, ['project-overview-pane.js']],
  [/\/paperless\/content\/[^/]+$/, ['pdf-pane.js', 'media-pane.js']],
  [/\.pdf$/i, ['pdf-pane.js']],
  [/\.(png|jpe?g|gif|webp|mp3|mp4|webm|ogg)$/i, ['media-pane.js']],
  [/\.(json|jsonld|jsonl|ndjson)$/i, ['excalidraw-pane.js', 'json-pane.js']],
  [/\.(ttl|jsonld|nt|nq|trig|n3)$|\/profile\/card$/i, ['history-pane.js', 'kgdiff-pane.js']],
  [/\/(panes\/toolIndex|settings\/tool-?index)\.(ttl|jsonld)$/i, ['tool-index-pane.js']],
  [/\/$/, ['folder2-pane.js']],
]

/** Split the configured URLs into those hinted for this subject (load first) and the rest. */
export function orderForSubject(urls: string[], subjectUri: string | null): { first: string[]; rest: string[] } {
  let path = ''
  try { path = subjectUri ? new URL(subjectUri).pathname : '' } catch { path = '' }
  const names = new Set<string>()
  if (path) for (const [re, files] of PANE_HINTS) if (re.test(path)) files.forEach((f) => names.add(f))
  const first = urls.filter((u) => names.has(bundleName(u)))
  return { first, rest: urls.filter((u) => !first.includes(u)) }
}

export interface LoadResult {
  added: PaneModule[]
  failed: { url: string; error: string }[]
  skipped: string[]
}

/** Import in parallel, register in list order (registration order is pane priority). */
export async function loadPanes(
  urls: string[],
  registry: PaneRegistry,
  importer: (url: string) => Promise<any> = (u) => import(/* @vite-ignore */ u),
): Promise<LoadResult> {
  const result: LoadResult = { added: [], failed: [], skipped: [] }
  const mods = urls.map((u) =>
    importer(u).then(
      (m) => ({ url: u, mod: m && (m.default ?? m) }),
      (err) => ({ url: u, error: String(err?.message ?? err) }),
    ),
  )
  for (const pending of mods) {
    const r: any = await pending
    if (r.error) { result.failed.push({ url: r.url, error: r.error }); continue }
    const p = r.mod
    if (!isPaneModule(p)) { result.failed.push({ url: r.url, error: 'not a pane (needs name, label() and render())' }); continue }
    if (registry.list.some((x) => x.name === p.name)) { result.skipped.push(r.url); continue }
    registry.register(p)
    result.added.push(p)
  }
  pinLast(registry.list)
  return result
}

/**
 * Calls `load` when runtime panes are switched on and whenever the address list changes while
 * they are on (adding an address must not need an off/on toggle). Feed it the pane settings on
 * every config change, and once at start.
 */
export function paneConfigWatcher(load: () => void): (panes: { enabled: boolean; urls: string[] }) => void {
  let last = ''
  return (panes) => {
    const key = panes.enabled ? panes.urls.join('\n') : ''
    if (key && key !== last) load()
    last = key
  }
}
