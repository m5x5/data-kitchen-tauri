/**
 * A file or folder on this Mac, picked in the native dialog, as a space. Addresses look like
 * dk-local://<token>/<path>; the token stands for what the user picked (src-tauri/src/files.rs).
 */
import { SpaceError, type Entry, type Space, type Stat } from './types'
import { isAuxiliary, isFolder } from './url'

export const LOCAL = 'dk-local://'

export interface Picked {
  token: string
  name: string
  folder: boolean
  path: string
}

export type PickKind = 'open-files' | 'open-folder' | 'save-file' | 'save-folder'

interface LocalEntry {
  name: string
  folder: boolean
  size: number
  modified: number | null
}

type Invoke = <T>(cmd: string, args?: any, options?: any) => Promise<T>

export const localUrl = (p: Picked) => `${LOCAL}${p.token}/${p.folder ? '' : encodeURIComponent(p.name)}`

const TYPES: Record<string, string> = {
  ttl: 'text/turtle', n3: 'text/n3', nt: 'application/n-triples', nq: 'application/n-quads', trig: 'application/trig', jsonld: 'application/ld+json', rdf: 'application/rdf+xml',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', xml: 'application/xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic', ico: 'image/x-icon',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf', zip: 'application/zip', epub: 'application/epub+zip', ics: 'text/calendar', vcf: 'text/vcard',
}
export const typeForName = (name: string) => TYPES[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream'

export function localSpace(invoke: Invoke): Space {
  const at = (url: string) => {
    const m = /^dk-local:\/\/([0-9a-f]+)\/(.*)$/.exec(url)
    if (!m) throw new SpaceError('not a chosen file or folder')
    const path = m[2].replace(/\/$/, '').split('/').map((s) => {
      const name = decodeURIComponent(s)
      if (name.includes('/')) throw new SpaceError(`"${name}" cannot be a file name on this Mac`)
      return name
    })
    return { token: m[1], path: path.join('/') }
  }
  const call = async <T>(cmd: string, args?: unknown, options?: unknown): Promise<T> => {
    try { return await invoke<T>(cmd, args, options) } catch (e) { throw new SpaceError(String((e as Error)?.message ?? e)) }
  }
  const stat = async (url: string): Promise<Stat | null> => {
    const e = await call<LocalEntry | null>('files_stat', at(url))
    return e && { url, container: e.folder, size: e.size, storageRoot: false, type: e.folder ? undefined : typeForName(e.name) }
  }
  return {
    kind: 'local',
    stat,
    async list(url) {
      const st = await stat(url)
      if (!st?.container) return null
      const [list, links] = await call<[LocalEntry[], number]>('files_list', at(url))
      const entries = list.map((e): Entry => ({
        url: url + encodeURIComponent(e.name.normalize('NFC')) + (e.folder ? '/' : ''),
        container: e.folder,
        size: e.folder ? undefined : e.size,
        modified: e.modified ? new Date(e.modified).toISOString() : undefined,
      }))
      return { entries: entries.filter((e) => !isAuxiliary(e.url)), storageRoot: false, foreign: Array.from({ length: links }, () => 'a link or special file') }
    },
    async read(url) {
      const p = at(url)
      const bytes = new Uint8Array(await call<ArrayBuffer>('files_read', p))
      return { url, container: false, storageRoot: false, type: typeForName(p.path), bytes }
    },
    async write(url, bytes, opts) {
      const p = at(url)
      await call('files_write', bytes, { headers: { 'x-token': p.token, 'x-path': encodeURIComponent(p.path), 'x-replace': opts.create ? '0' : '1' } })
    },
    async mkdir(url) { await call('files_mkdir', at(url)) },
    async remove(url) { throw new SpaceError(`${isFolder(url) ? 'Folders' : 'Files'} on this Mac are never deleted here`) },
  }
}
