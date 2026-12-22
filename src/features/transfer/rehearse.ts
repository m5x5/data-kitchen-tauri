/**
 * A rehearsal: the library runs for real against a fetch that reads the pod and keeps every write in
 * memory. What it would do is then known without a second set of rules that could differ from it.
 */
import { canParse, containedResources } from 'zeroth-pod/src/rdf.ts'
import { baseType } from 'zeroth-pod/src/layout.ts'
import { addressOf, isRead, isRules, LOOK, methodOf, missing, parentOf, versionOf, type Fetch } from './login'

export interface Change {
  url: string
  kind: 'add' | 'replace' | 'delete'
  /** The version that would be replaced or deleted. */
  version?: string
}

/** Small RDF documents stay in memory, because the library reads people and rules again. */
const KEEP_ONE = 512 * 1024
const KEEP_ALL = 32 * 1024 * 1024

type Body = string | Uint8Array
interface Kept { type: string; etag: string; size: number; body?: Body; once?: boolean }

/** `readsBack`: the library reads every write once to verify it. Large bodies are kept until then, a few at a time. */
export function rehearse(read: Fetch, { readsBack }: { readsBack: boolean }): { fetch: Fetch; changes: Change[] } {
  const changes: Change[] = []
  const written = new Map<string, Kept | 'gone'>()
  const folders = new Set<string>()
  let kept = 0
  let n = 0
  const inNewFolder = (url: string) => {
    for (let i = url.indexOf('/', 8); i >= 0; i = url.indexOf('/', i + 1)) if (i + 1 < url.length && folders.has(url.slice(0, i + 1))) return true
    return false
  }
  const nothing = () => new Response(null, { status: 404 })
  const answer = async (url: string, init?: RequestInit): Promise<Response> => {
    const w = written.get(url)
    if (w === 'gone' || (!w && inNewFolder(url))) return nothing()
    if (url.endsWith('/') && methodOf(url, init) === 'GET') {
      const inside = [...written].filter(([u]) => u !== url && !isRules(u) && parentOf(u) === url)
      // Before a folder is deleted it is listed, and by then it has to be empty here, too.
      if (inside.length) {
        const r = w ? null : await read(url, init)
        if (r && !r.ok) return r
        const members = new Set(r ? containedResources(await r.text(), url, baseType(r.headers.get('content-type') ?? 'text/turtle')) : [])
        for (const [u, x] of inside) if (x === 'gone') members.delete(u); else members.add(u)
        const headers = new Headers(r?.headers)
        headers.set('content-type', 'text/turtle')
        for (const h of ['content-length', 'content-encoding']) headers.delete(h)
        return new Response([...members].map((m) => `<${url}> <http://www.w3.org/ns/ldp#contains> <${m}> .`).join('\n'), { headers })
      }
    }
    if (!w) return read(url, init)
    const headers = { 'content-type': w.type, etag: w.etag, 'content-length': String(w.size) }
    if (methodOf(url, init) === 'HEAD') return new Response(null, { headers })
    if (w.body === undefined) throw new Error('it is too large to be checked in advance')
    const r = new Response(w.body as BodyInit, { headers })
    if (w.once) w.body = undefined
    return r
  }
  return {
    changes,
    fetch: async (input, init) => {
      const url = addressOf(input)
      const method = methodOf(input, init)
      init?.signal?.throwIfAborted()
      if (isRead(method)) return answer(url, init)
      const headers = new Headers(init?.headers)
      const now = headers.get('if-none-match') === '*' ? null : await answer(url, { method: 'HEAD', headers: LOOK, signal: init?.signal })
      if (now && !now.ok && !missing(now)) return now
      const there = !!now?.ok
      const version = headers.get('if-match') ?? (there ? versionOf(now!) : undefined)
      if (method === 'DELETE') {
        if (!there) return nothing()
        changes.push({ url, kind: 'delete', version })
        written.set(url, 'gone')
        return new Response(null, { status: 204 })
      }
      if (method !== 'PUT') throw new Error(`Unexpected ${method} in a rehearsal`)
      changes.push(there ? { url, kind: 'replace', version } : { url, kind: 'add' })
      const body = (init?.body ?? '') as Body
      const type = baseType(headers.get('content-type'))
      const stays = canParse(type) && body.length <= KEEP_ONE && kept + body.length <= KEEP_ALL
      if (stays) kept += body.length
      const etag = `"rehearsal-${++n}"`
      written.set(url, { type, etag, size: body.length, body: stays || readsBack ? body : undefined, once: !stays })
      if (url.endsWith('/') && !there) folders.add(url)
      return new Response(null, { status: there ? 205 : 201, headers: { etag } })
    },
  }
}

export interface Sizes { bytes: number; unknown: boolean }

/**
 * For the rehearsal only: files that are not RDF and that the other side does not have need not be
 * loaded, their size is enough. The library gets an empty body for them, which is never stored in a pod.
 */
export function withoutBodies(read: Fetch, otherHas: (url: string) => Promise<boolean>, sizes: Sizes): Fetch {
  return async (input, init) => {
    const url = addressOf(input)
    if (methodOf(input, init) !== 'GET' || url.endsWith('/') || isRules(url)) return read(input, init)
    const head = await read(url, { ...init, method: 'HEAD' })
    if (!head.ok) return read(input, init)
    const size = head.headers.get('content-length')
    if (size === null) sizes.unknown = true
    else sizes.bytes += Number(size)
    if (canParse(baseType(head.headers.get('content-type'))) || (await otherHas(url))) return read(input, init)
    return new Response(new Uint8Array(), { status: 200, headers: head.headers })
  }
}
