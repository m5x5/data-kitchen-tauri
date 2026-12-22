/** An in-memory Solid pod behind a fetch function: LDP folders, conditional requests, WAC. For unit tests. */
import * as $rdf from 'rdflib'
import { parseAcl } from '../src/features/files/engine/acl'

export const ME = 'https://me.example/card#me'
export const ACL_PREFIX = '@prefix acl: <http://www.w3.org/ns/auth/acl#>. @prefix foaf: <http://xmlns.com/foaf/0.1/>.\n'

interface Res { bytes: Uint8Array; type: string; etag: string }

export class MemoryPod {
  files = new Map<string, Res>()
  folders = new Set<string>()
  log: string[] = []
  /** Return a status (or throw) to make a request fail. */
  intercept: (method: string, url: string, init: RequestInit) => number | void | Promise<number | void> = () => {}
  /** Like sparq: deleting a file leaves its .acl. Like CSS: false. */
  keepsAclOnDelete = true
  /** Extra ldp:contains members reported by the server. */
  extraMembers: Record<string, string[]> = {}
  private n = 0

  constructor(readonly root: string, public agent: string | null = ME, owner = ME) {
    this.folders.add(root)
    this.put('.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${owner}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`)
  }

  put(path: string, body: string | Uint8Array, type = 'text/turtle') {
    const url = this.root + path
    this.mkdirs(url)
    this.files.set(url, { bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body, type, etag: `"${++this.n}"` })
    return url
  }
  mkdir(path: string) { this.mkdirs(this.root + path); return this.root + path }
  private mkdirs(url: string) {
    let p = url.endsWith('/') ? url : url.slice(0, url.lastIndexOf('/') + 1)
    while (p.startsWith(this.root)) { this.folders.add(p); p = p.slice(0, p.slice(0, -1).lastIndexOf('/') + 1) }
  }
  text(path: string) { const f = this.files.get(this.root + path); return f && new TextDecoder().decode(f.bytes) }
  /** All addresses, relative to the root. */
  tree() { return [...this.folders, ...this.files.keys()].map((u) => u.slice(this.root.length)).filter(Boolean).sort() }

  modes(url: string): Set<string> {
    const res = url.replace(/\.acl$/, '')
    let at = res
    for (;;) {
      const f = this.files.get(at + '.acl')
      if (f) {
        const doc = parseAcl($rdf, new TextDecoder().decode(f.bytes), at + '.acl', at)
        const rows = doc.rows.filter((r) => (at === res ? r.self : r.contents) && (r.who === 'public' || (this.agent && (r.who === 'authenticated' || r.id === this.agent))))
        return new Set(rows.flatMap((r) => r.modes))
      }
      if (at === this.root || !at.startsWith(this.root)) return new Set()
      at = at.slice(0, at.slice(0, -1).lastIndexOf('/') + 1)
    }
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET'
    const h = new Headers(init.headers)
    this.log.push(`${method} ${url.slice(this.root.length)}`)
    const forced = await this.intercept(method, url, init)
    if (forced) return new Response(null, { status: forced })
    if (!url.startsWith(this.root)) return new Response(null, { status: this.agent ? 403 : 401 })
    const acl = url.endsWith('.acl')
    const modes = this.modes(url)
    const need = acl ? 'Control' : method === 'GET' || method === 'HEAD' ? 'Read' : 'Write'
    if (!modes.has(need)) return new Response(null, { status: this.agent ? 403 : 401 })
    const cur = this.files.get(url)
    const isFolder = url.endsWith('/')
    const exists = isFolder ? this.folders.has(url) : !!cur
    if (h.get('if-none-match') === '*' && exists) return new Response(null, { status: 412 })
    if (h.has('if-match') && h.get('if-match') !== cur?.etag) return new Response(null, { status: 412 })
    if (method === 'GET' || method === 'HEAD') {
      if (!exists) return new Response(null, { status: 404 })
      const types = isFolder ? ['http://www.w3.org/ns/ldp#Container', ...(url === this.root ? ['http://www.w3.org/ns/pim/space#Storage'] : [])] : []
      const headers = new Headers({
        link: [`<${url}.acl>; rel="acl"`, '<https://pod.example/.well-known/solid>; rel="describedby"', ...types.map((t) => `<${t}>; rel="type"`)].join(', '),
        'content-type': cur?.type ?? 'text/turtle',
        ...(cur ? { etag: cur.etag } : {}),
      })
      const body = isFolder
        ? [...new Set([...this.children(url), ...(this.extraMembers[url.slice(this.root.length)] ?? [])])].map((c) => `<${url}> <http://www.w3.org/ns/ldp#contains> <${c}>.`).join('\n')
        : (cur!.bytes as BodyInit)
      return new Response(method === 'HEAD' ? null : body, { status: 200, headers })
    }
    if (method === 'PUT') {
      const other = isFolder ? this.files.has(url.slice(0, -1)) : this.folders.has(url + '/')
      if (other) return new Response(null, { status: 409 })
      if (isFolder) this.mkdirs(url)
      else this.put(url.slice(this.root.length), new Uint8Array(await new Response(init.body).arrayBuffer()), h.get('content-type') ?? 'application/octet-stream')
      return new Response(null, { status: exists ? 204 : 201 })
    }
    if (method === 'DELETE') {
      if (!exists) return new Response(null, { status: 404 })
      if (isFolder && this.children(url).length) return new Response(null, { status: 409 })
      if (isFolder) this.folders.delete(url)
      else this.files.delete(url)
      if (!acl && !this.keepsAclOnDelete) this.files.delete(url + '.acl')
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 405 })
  }

  private children(folder: string): string[] {
    return [...this.folders, ...this.files.keys()].filter((u) => u !== folder && u.startsWith(folder) && !u.endsWith('.acl') && /^[^/]+\/?$/.test(u.slice(folder.length)))
  }
}
