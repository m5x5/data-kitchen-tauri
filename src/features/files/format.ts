import { mash } from '../../solid'
import { parentOf, isFolder, displayUrl } from './engine/url'
import { LOCAL, type Picked } from './engine/local'
import { store } from '../../store'

export function bytesText(n: number | null | undefined): string {
  if (n == null) return ''
  if (n < 1000) return `${n} B`
  const u = ['kB', 'MB', 'GB', 'TB']
  let i = -1
  do { n /= 1000; i++ } while (n >= 1000 && i < u.length - 1)
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`
}

const picked = new Map<string, Picked>()
export const rememberPicked = (p: Picked) => { picked.set(p.token, p) }

/** Address for reading: local places by their path, the embedded pod as "./…". */
export function label(url: string): string {
  if (url.startsWith(LOCAL)) {
    const [token, ...rest] = url.slice(LOCAL.length).split('/')
    const p = picked.get(token)
    if (!p) return 'this Mac'
    return p.folder ? p.path.replace(/\/$/, '') + '/' + displayUrl(rest.join('/')) : p.path
  }
  const local = store.localBase
  return local && url.startsWith(local) ? './' + displayUrl(url.slice(local.length)) : displayUrl(url)
}

/** SolidOS keeps what it loaded: make it read changed places again when they are shown next. */
export function forget(urls: string[]): void {
  const docs = new Set<string>()
  for (const u of urls) {
    if (!/^https?:/.test(u)) continue
    docs.add(u)
    const p = parentOf(u)
    if (p) docs.add(p)
    if (isFolder(u)) docs.add(u)
  }
  for (const d of docs) {
    try { mash.kb.fetcher.unload(mash.$rdf.sym(d)) } catch { /* was not loaded */ }
  }
}
