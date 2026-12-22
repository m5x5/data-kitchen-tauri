import { beforeEach, describe, expect, it } from 'vitest'
import { copyUri, download, lineDiff, overwrite, saveCopy, sha256, upload, type Edit, type SyncDeps } from '../src/features/editors/sync'

const enc = (s: string) => new TextEncoder().encode(s)
const content = async (s: string) => ({ data: enc(s), hash: await sha256(enc(s)) })
/** A small server with versions and conditions. */
class Server {
  files = new Map<string, { body: string; v: number }>()
  etags = true
  log: string[] = []
  /** Something that happens between the check and the upload. */
  beforePut: (() => void) | null = null
  set(u: string, body: string) { this.files.set(u, { body, v: (this.files.get(u)?.v ?? 0) + 1 }) }
  etag(u: string) { const f = this.files.get(u); return f && this.etags ? `"${f.v}"` : null }
  fetch = async (u: string, init: RequestInit = {}) => {
    const m = init.method ?? 'GET'
    const h = new Headers(init.headers)
    this.log.push(m)
    const head = () => new Headers(this.etag(u) ? { etag: this.etag(u)! } : {})
    if (m === 'GET' || m === 'HEAD') { const f = this.files.get(u); return f ? new Response(m === 'GET' ? f.body : null, { headers: head() }) : new Response(null, { status: 404 }) }
    this.beforePut?.()
    if (h.has('if-match') && h.get('if-match') !== this.etag(u)) return new Response(null, { status: 412 })
    if (h.get('if-none-match') === '*' && this.files.has(u)) return new Response(null, { status: 412 })
    this.set(u, new TextDecoder().decode(init.body as Uint8Array))
    return new Response(null, { status: 204, headers: head() })
  }
}
const U = 'https://pod/notes.md'
let s: Server
let d: SyncDeps
beforeEach(() => { s = new Server(); s.set(U, 'one'); d = { fetch: s.fetch, hash: sha256 } })
async function open(): Promise<Edit> {
  const r = (await download(U, d))!
  return { id: 'e1', uri: U, fileName: 'notes.md', editor: { name: 'E', path: '/E.app' }, contentType: 'text/markdown', etag: r.etag, syncedHash: await sha256(r.data), started: 0, changed: false }
}

describe('upload', () => {
  it('uploads a saved file with the version it is based on', async () => {
    const e = await open()
    expect(await upload(e, await content('two'), d)).toMatchObject({ ok: true, etag: '"2"' })
    expect(s.files.get(U)!.body).toBe('two')
  })
  it('does nothing when the content is unchanged', async () => {
    const e = await open(); s.log = []
    expect(await upload(e, await content('one'), d)).toMatchObject({ ok: true })
    expect(s.log).toEqual([])
  })
  it('never overwrites a newer version', async () => {
    const e = await open()
    s.set(U, 'somebody else')
    expect(await upload(e, await content('two'), d)).toEqual({ ok: false, conflict: { kind: 'changed' } })
    expect(s.files.get(U)!.body).toBe('somebody else')
    expect(s.log).not.toContain('PUT')
  })
  it('uploads when only the version is new and the content is the same (pod restarted)', async () => {
    const e = await open()
    s.set(U, 'one')
    expect(await upload(e, await content('two'), d)).toMatchObject({ ok: true, etag: '"3"' })
    expect(s.files.get(U)!.body).toBe('two')
  })
  it('is still stopped by the server after a restart when a change comes in between', async () => {
    const e = await open()
    s.set(U, 'one')
    s.beforePut = () => s.set(U, 'race')
    expect(await upload(e, await content('two'), d)).toEqual({ ok: false, conflict: { kind: 'changed' } })
    expect(s.files.get(U)!.body).toBe('race')
  })
  it('is stopped by the server when the change comes in between', async () => {
    const e = await open()
    s.beforePut = () => s.set(U, 'race')
    expect(await upload(e, await content('two'), d)).toEqual({ ok: false, conflict: { kind: 'changed' } })
    expect(s.files.get(U)!.body).toBe('race')
  })
  it('asks when the resource is gone or has no version', async () => {
    const e = await open()
    s.files.delete(U)
    expect(await upload(e, await content('two'), d)).toEqual({ ok: false, conflict: { kind: 'deleted' } })
    s.set(U, 'one'); s.etags = false
    expect(await upload({ ...e, etag: null }, await content('two'), d)).toEqual({ ok: false, conflict: { kind: 'no-version' } })
    expect(s.files.get(U)!.body).toBe('one')
  })
  it('recognises an earlier upload whose answer was lost', async () => {
    const e = await open()
    s.set(U, 'two')
    expect(await upload(e, await content('two'), d)).toMatchObject({ ok: true, etag: '"2"' })
  })
  it('explains refusals', async () => {
    const e = await open()
    const real = s.fetch
    d.fetch = async (u, i) => (i?.method === 'PUT' ? new Response(null, { status: 403 }) : real(u, i))
    expect(await upload(e, await content('two'), d)).toEqual({ ok: false, error: 'Your WebID may not write this resource.' })
  })
})

describe('conflicts', () => {
  it('replaces only the version that was shown', async () => {
    const e = await open()
    s.set(U, 'newer')
    const seen = await download(U, d)
    s.set(U, 'even newer')
    expect(await overwrite(e, await content('two'), seen, d)).toMatchObject({ ok: false, conflict: { kind: 'changed' } })
    expect(await overwrite(e, await content('two'), await download(U, d), d)).toMatchObject({ ok: true })
    expect(s.files.get(U)!.body).toBe('two')
  })
  it('creates a deleted resource again, unless it is back', async () => {
    const e = await open()
    expect(await overwrite(e, await content('two'), null, d)).toMatchObject({ ok: false })
    s.files.delete(U)
    expect(await overwrite(e, await content('two'), null, d)).toMatchObject({ ok: true })
  })
  it('saves a copy under a free name', async () => {
    const e = await open()
    s.set(copyUri(U), 'taken')
    expect(await saveCopy(e, await content('two'), d)).toBe(copyUri(U, 2))
    expect(s.files.get(copyUri(U))!.body).toBe('taken')
    expect(decodeURIComponent(copyUri('https://p/a.b/c'))).toBe('https://p/a.b/c (my changes)')
  })
  it('shows the difference by line', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'x' }, { op: ' ', text: 'c' }])
    expect(lineDiff('a\0', 'b')).toBeNull()
  })
})
