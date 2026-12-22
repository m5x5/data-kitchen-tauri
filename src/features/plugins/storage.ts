/**
 * Where the plugin system's files live: the app's "ui" folder on this Mac, or a folder on a pod.
 * prefs.json (which place, bar on or off) and the icon cache always stay on this Mac.
 */
import { backend, inTauri } from '../../backend'

export interface Storage {
  read(path: string): Promise<string | null>
  write(path: string, text: string): Promise<void>
}

const local = {
  read: (p: string) => localStorage.getItem('dk-ui:' + p),
  write: (p: string, t: string) => localStorage.setItem('dk-ui:' + p, t),
}
/** The dev window can run an older binary than this page: keep the files in localStorage then. */
const missing = (e: unknown) => /not found|not allowed/i.test(String(e))

export const macStorage: Storage = {
  async read(path) {
    if (!inTauri) return local.read(path)
    try { return await backend.invoke<string | null>('ui_doc_read', { path }) } catch (e) { if (missing(e)) return local.read(path); throw e }
  },
  async write(path, text) {
    if (!inTauri) return local.write(path, text)
    try { await backend.invoke('ui_doc_write', { path, text }) } catch (e) { if (missing(e)) return local.write(path, text); throw e }
  },
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/**
 * Files in a pod folder. A save names the version it was based on (ETag), so a change made
 * somewhere else is reported instead of overwritten.
 */
export function podStorage(folder: string, fetch: Fetch): Storage {
  const etags = new Map<string, string | null>()
  const fail = (what: string, r: Response) => {
    if (r.status === 401 || r.status === 403) return new Error(`${what}: your login has no access to ${folder}`)
    if (r.status === 412) return new Error(`${what}: the file was changed somewhere else. Reload the menus and try again.`)
    return new Error(`${what}: the pod answered ${r.status}`)
  }
  return {
    async read(path) {
      const r = await fetch(folder + path, { headers: { Accept: 'text/turtle' }, cache: 'no-store' })
      if (r.status === 404) { etags.set(path, null); return null }
      if (!r.ok) throw fail(`Could not read ${path}`, r)
      etags.set(path, r.headers.get('etag'))
      return r.text()
    },
    async write(path, text) {
      const known = etags.get(path)
      const headers: Record<string, string> = { 'Content-Type': 'text/turtle' }
      if (known) headers['If-Match'] = known
      else if (known === null) headers['If-None-Match'] = '*'
      const r = await fetch(folder + path, { method: 'PUT', headers, body: text })
      if (!r.ok) throw fail(`Could not save ${path}`, r)
      let tag = r.headers.get('etag')
      if (!tag) tag = (await fetch(folder + path, { method: 'HEAD', cache: 'no-store' })).headers.get('etag')
      if (tag) etags.set(path, tag)
      else etags.delete(path)
    },
  }
}

export function podFolder(input: string): string {
  let u: URL
  try { u = new URL(input.trim()) } catch { throw new Error('Enter the full address of a folder on your pod') }
  if (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) throw new Error('The pod folder needs an https address')
  if (u.search || u.hash || u.username) throw new Error('Enter a folder address without ? or #')
  return u.href.endsWith('/') ? u.href : u.href + '/'
}
