/**
 * Upload of an externally edited file. A resource is only replaced while it is still the version the
 * file is based on: checked before the upload and again by the server (If-Match). Everything else is
 * a conflict that the user decides.
 */
export interface Edit {
  id: string; uri: string; fileName: string; editor: { name: string; path: string }; contentType: string
  etag: string | null; syncedHash: string; started: number; changed: boolean
}
export interface Content { data: Uint8Array; hash: string }

export type Conflict =
  | { kind: 'changed' }
  | { kind: 'deleted' }
  /** The server gives no usable version, so nobody can promise that the upload is safe. */
  | { kind: 'no-version' }
export type SyncResult = { ok: true; hash: string; etag: string | null } | { ok: false; conflict: Conflict } | { ok: false; error: string }

export interface SyncDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  hash: (data: Uint8Array) => Promise<string>
}

export class EditError extends Error {}

export async function sha256(data: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource))
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const FRESH: RequestInit = { headers: { Accept: '*/*' }, cache: 'no-store' }
const isWeak = (e: string) => e.startsWith('W/')

export function explain(status: number, what: 'read' | 'write'): string {
  if (status === 401) return what === 'read' ? 'This resource is private. Log in to edit it.' : 'You are not logged in (any more). Log in and upload again.'
  if (status === 403) return `Your WebID may not ${what} this resource.`
  if (status === 404) return 'There is nothing at this address (404).'
  if (status === 413) return 'The file is too large for the server.'
  if (status === 507) return 'The pod is full.'
  return `The server answered with status ${status}.`
}

async function ask(d: SyncDeps, uri: string, init: RequestInit): Promise<Response> {
  try { return await d.fetch(uri, init) } catch { throw new EditError('The server could not be reached.') }
}

/** Current server version. */
export async function download(uri: string, d: SyncDeps): Promise<{ data: Uint8Array; etag: string | null; contentType: string } | null> {
  const r = await ask(d, uri, FRESH)
  if (r.status === 404 || r.status === 410) return null
  if (!r.ok) throw new EditError(explain(r.status, 'read'))
  return { data: new Uint8Array(await r.arrayBuffer()), etag: r.headers.get('etag'), contentType: r.headers.get('content-type') ?? '' }
}

async function put(e: Edit, c: Content, cond: Record<string, string>, d: SyncDeps): Promise<SyncResult> {
  const r = await ask(d, e.uri, { method: 'PUT', headers: { 'Content-Type': e.contentType || 'application/octet-stream', ...cond }, body: c.data as BodyInit })
  if (r.status === 412 || r.status === 409) return { ok: false, conflict: { kind: e.etag && isWeak(e.etag) ? 'no-version' : 'changed' } }
  if (!r.ok) return { ok: false, error: explain(r.status, 'write') }
  const etag = r.headers.get('etag')
  if (etag) return { ok: true, hash: c.hash, etag }
  // No version in the answer: take the current one only if it is really our content.
  const now = await download(e.uri, d).catch(() => null)
  return { ok: true, hash: c.hash, etag: now && (await d.hash(now.data)) === c.hash ? now.etag : null }
}

/** Upload a saved file if the resource has not changed since. */
export async function upload(e: Edit, c: Content, d: SyncDeps): Promise<SyncResult> {
  if (c.hash === e.syncedHash) return { ok: true, hash: c.hash, etag: e.etag }
  try {
    const now = await download(e.uri, d)
    if (!now) return { ok: false, conflict: { kind: 'deleted' } }
    const same = (await d.hash(now.data)) === e.syncedHash
    // A server can give unchanged content a new version, e.g. the embedded pod after a restart:
    // only a new version with other content is a change.
    if (!same && !(e.etag && e.etag === now.etag)) {
      // Already there, e.g. an upload whose answer was lost.
      if ((await d.hash(now.data)) === c.hash) return { ok: true, hash: c.hash, etag: now.etag }
      return { ok: false, conflict: { kind: 'changed' } }
    }
    if (!e.etag) return { ok: false, conflict: { kind: 'no-version' } }
    const etag = now.etag ?? e.etag
    return await put({ ...e, etag }, c, { 'If-Match': etag }, d)
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** The user has seen the conflict and wants their version: replaces exactly the version seen. */
export async function overwrite(e: Edit, c: Content, seen: { etag: string | null } | null, d: SyncDeps): Promise<SyncResult> {
  try {
    if (!seen) return await put({ ...e, etag: null }, c, { 'If-None-Match': '*' }, d)
    return await put({ ...e, etag: null }, c, seen.etag && !isWeak(seen.etag) ? { 'If-Match': seen.etag } : {}, d)
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** "notes.md" → "notes (my changes).md", "notes (my changes 2).md", … */
export function copyUri(uri: string, n = 1): string {
  const i = uri.lastIndexOf('/') + 1
  const name = uri.slice(i)
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  return uri.slice(0, i) + stem + encodeURIComponent(` (my changes${n > 1 ? ' ' + n : ''})`).replace(/\(/g, '%28').replace(/\)/g, '%29') + ext
}
export async function saveCopy(e: Edit, c: Content, d: SyncDeps): Promise<string> {
  for (let n = 1; n <= 20; n++) {
    const uri = copyUri(e.uri, n)
    if ((await ask(d, uri, { ...FRESH, method: 'HEAD' })).status !== 404) continue
    const r = await put({ ...e, uri, etag: null }, c, { 'If-None-Match': '*' }, d)
    if (r.ok) return uri
    if ('error' in r) throw new EditError(r.error)
  }
  throw new EditError('No free name for a copy was found.')
}

export type DiffLine = { op: ' ' | '+' | '-'; text: string }
/** Line diff for the conflict dialog; null when it is binary or too large to be useful. */
export function lineDiff(server: string, mine: string, max = 1500): DiffLine[] | null {
  if (/\0/.test(server) || /\0/.test(mine)) return null
  const a = server.split('\n')
  const b = mine.split('\n')
  if (a.length > max || b.length > max) return null
  const w = b.length + 1
  const lcs = new Uint32Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ op: ' ', text: a[i++] }); j++ }
    else if (i < a.length && (j >= b.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) out.push({ op: '-', text: a[i++] })
    else out.push({ op: '+', text: b[j++] })
  }
  return out
}
