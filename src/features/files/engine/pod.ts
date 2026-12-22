/** A Solid pod as a space: plain LDP requests through the fetch of one login. */
import { cleanUrl, isAuxiliary, isFolder, urlKey } from './url'
import { SpaceError, type Entry, type FileBody, type Listing, type Space, type Stat, type WriteOptions } from './types'

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const LDP = 'http://www.w3.org/ns/ldp#'
const STORAGE = 'http://www.w3.org/ns/pim/space#Storage'

/** Link header as [target, rel] pairs; one pair per rel value. */
export function parseLinks(header: string | null, base: string): [string, string][] {
  const out: [string, string][] = []
  for (const m of (header ?? '').matchAll(/<([^>]*)>((?:\s*;\s*[^\s=;,]+\s*=\s*(?:"[^"]*"|[^",;\s]+))*)/g)) {
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^",;\s]+))/i.exec(m[2])
    if (!rel) continue
    let href: string
    try { href = new URL(m[1], base).href } catch { continue }
    for (const r of (rel[1] ?? rel[2]).split(/\s+/)) if (r) out.push([href, r.toLowerCase()])
  }
  return out
}

export function describeStatus(status: number): string {
  switch (status) {
    case 401: return 'not logged in, or this login is not accepted here (401)'
    case 403: return 'this login has no permission (403)'
    case 404: return 'not found (404)'
    case 405: return 'the server does not allow this (405)'
    case 409: return 'conflict with something that is there already (409)'
    case 412: return 'it changed or appeared since the plan was made (412)'
    case 413: return 'too large for this server (413)'
    case 507: return 'the pod is full (507)'
    default: return `the server answered ${status}`
  }
}

export interface PodSpace extends Space {
  kind: 'pod'
  fetch: Fetch
  rdf: any
}

export function podSpace(fetch: Fetch, rdf: any): PodSpace {
  const request = async (url: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await fetch(url, { cache: 'no-store', ...init })
    } catch (e) {
      throw new SpaceError(`the server could not be reached (${(e as Error)?.message ?? e})`)
    }
  }
  const must = (res: Response) => {
    if (!res.ok) throw new SpaceError(describeStatus(res.status), res.status)
    return res
  }
  const statOf = (url: string, res: Response): Stat => {
    const links = parseLinks(res.headers.get('link'), url)
    const types = links.filter(([, r]) => r === 'type').map(([h]) => h)
    // Only a description file of its own: some servers link one shared document as "describedby".
    const meta = links.find(([h, r]) => (r === 'describedby' || r === 'meta') && h === cleanUrl(url) + '.meta')
    const size = Number(res.headers.get('content-length'))
    return {
      url,
      container: isFolder(url) || types.some((t) => t === LDP + 'Container' || t === LDP + 'BasicContainer'),
      type: res.headers.get('content-type') ?? undefined,
      etag: res.headers.get('etag') ?? undefined,
      size: res.headers.has('content-length') && Number.isFinite(size) ? size : undefined,
      storageRoot: types.includes(STORAGE),
      aclUrl: links.find(([, r]) => r === 'acl')?.[0],
      metaUrl: meta?.[0],
      owners: links.filter(([, r]) => r === 'http://www.w3.org/ns/solid/terms#owner').map(([h]) => h),
      publicRead: /public\s*=\s*"[^"]*\bread\b/i.test(res.headers.get('wac-allow') ?? ''),
    }
  }

  const space: PodSpace = {
    kind: 'pod',
    fetch,
    rdf,
    async stat(url) {
      let res = await request(url, { method: 'HEAD' })
      // Some ordinary web servers do not answer HEAD.
      if (res.status === 405 || res.status === 501) res = await request(url)
      if (res.status === 404 || res.status === 410) return null
      return statOf(url, must(res))
    },
    async list(url) {
      const res = await request(url, { headers: { accept: 'text/turtle' } })
      if (res.status === 404 || res.status === 410) return null
      must(res)
      const st = statOf(url, res)
      const type = (st.type ?? '').split(';')[0].trim().toLowerCase()
      const text = await res.text()
      if (type !== 'text/turtle') throw new SpaceError(`not a Solid folder (the server sent ${type || 'no type'})`)
      const g = rdf.graph()
      try { rdf.parse(text, g, url, 'text/turtle') } catch (e) { throw new SpaceError(`the folder listing could not be read (${(e as Error).message})`) }
      return listing(g, url, st)
    },
    async read(url): Promise<FileBody> {
      const res = must(await request(url, { headers: { accept: '*/*' } }))
      const st = statOf(url, res)
      if (st.container) throw new SpaceError('this is a folder, not a file')
      return { ...st, bytes: new Uint8Array(await res.arrayBuffer()) }
    },
    async write(url, bytes, opts: WriteOptions) {
      const headers: Record<string, string> = { 'content-type': opts.type }
      if (opts.create) headers['if-none-match'] = '*'
      else if (strong(opts.etag)) headers['if-match'] = opts.etag!
      must(await request(url, { method: 'PUT', headers, body: bytes as BodyInit }))
    },
    async mkdir(url) {
      must(await request(url, {
        method: 'PUT',
        headers: { 'content-type': 'text/turtle', link: `<${LDP}BasicContainer>; rel="type"` },
        body: '',
      }))
    },
    async remove(url, etag) {
      const res = await request(url, { method: 'DELETE', headers: strong(etag) ? { 'if-match': etag! } : {} })
      if (res.status !== 404 && res.status !== 410) must(res)
    },
  }
  return space

  function listing(g: any, url: string, st: Stat): Listing {
    const LDP_CONTAINS = rdf.sym(LDP + 'contains')
    const entries = new Map<string, Entry>()
    const foreign: string[] = []
    const path = new URL(url).pathname
    for (const s of g.statementsMatching(undefined, LDP_CONTAINS, undefined)) {
      const folder: string = s.subject.value
      const member: string = s.object.value
      // The server may name itself differently (a proxy, localhost); the path has to agree.
      let own = false
      try { own = urlKey(folder) === urlKey(url) || new URL(folder).pathname === path } catch { /* not a URL */ }
      const rest = member.startsWith(folder) ? member.slice(folder.length) : ''
      const child = url + rest
      if (!own || !/^[^/?#]+\/?$/.test(rest) || new URL(child).href !== child || cleanUrl(child) === url) {
        foreign.push(member)
        continue
      }
      if (isAuxiliary(child)) continue
      const val = (p: string) => g.any(s.object, rdf.sym(p))?.value as string | undefined
      const size = val('http://www.w3.org/ns/posix/stat#size')
      entries.set(child, {
        url: child,
        container: isFolder(child),
        size: size != null && Number.isFinite(Number(size)) ? Number(size) : undefined,
        modified: val('http://purl.org/dc/terms/modified'),
      })
    }
    return {
      entries: [...entries.values()].sort((a, b) => Number(b.container) - Number(a.container) || a.url.localeCompare(b.url)),
      storageRoot: st.storageRoot,
      aclUrl: st.aclUrl,
      metaUrl: st.metaUrl,
      foreign,
    }
  }
}

const strong = (etag?: string) => !!etag && !etag.startsWith('W/')
