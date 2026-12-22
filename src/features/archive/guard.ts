/**
 * Limits around zeroth-pod's handoff.ts. The session fetch adds the login to every address it is
 * given, and what comes back from 127.0.0.1:47800 is only as good as the program listening there.
 * So the session fetch handed over here answers for one folder or document of the pod only.
 */
export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export const ARCHIVE = 'http://127.0.0.1:47800'
/** No archive: nothing can listen on port 0, and browsers refuse it. */
export const NOWHERE = 'http://127.0.0.1:0'

/** ".." in a path, also hidden behind an encoded slash that some servers decode. */
function climbs(path: string): boolean {
  return path.split('/').some((segment) => {
    let s = segment
    try { s = decodeURIComponent(segment) } catch { /* keep it as written */ }
    return s.split(/[\\/]/).some((part) => part === '..' || part === '.')
  })
}

/** Is `line` meant as an archive share? Same rule as handoff.ts droppedShare(). */
export function claimsShare(text: string, archive = ARCHIVE): string | undefined {
  return text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith(`${archive}/out/`))
}

/** The share address if it is well-formed: `<archive>/out/<random id>/<path>`, nothing else. */
export function checkedShare(address: string, archive = ARCHIVE): string | undefined {
  if (!address.startsWith(`${archive}/out/`) || /[\s\\?#]/.test(address)) return undefined
  const path = address.slice(archive.length)
  if (climbs(path) || !/^\/out\/[A-Za-z0-9_-]{16,128}\//.test(path)) return undefined
  try {
    const url = new URL(address)
    return url.origin === new URL(archive).origin ? url.href : undefined
  } catch {
    return undefined
  }
}

export interface Guarded {
  fetch: Fetch
  /** What this copy wrote, access rules included. */
  created: Set<string>
  /** Sent, but the answer never came (cancelled, connection lost): may be there. */
  unsure: Set<string>
  /** Access rules that were there before. */
  present: Set<string>
}

/** What the person agreed to: addresses in the pod. */
export interface Plan {
  /** Files and folders. */
  items: Set<string>
  /** Access rules; does this one let somebody other than the owner read? */
  rules: Map<string, boolean>
  /** Looks into a rule again when it is written: the archive could send another one the second time. */
  opens: (text: string, acl: string) => boolean
  /** Does this folder listing name nothing? */
  empty: (listing: Response, folder: string) => Promise<boolean>
}

export class OutOfScope extends Error {}

function cancelled(): Error {
  return new DOMException('Cancelled', 'AbortError')
}

function resolveInScope(input: RequestInfo | URL, scope: string): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  let url: URL
  try { url = new URL(raw) } catch { throw new OutOfScope(`Not an address: ${raw}`) }
  url.hash = ''
  const inside = scope.endsWith('/') ? url.href.startsWith(scope) : url.href === scope || url.href === `${scope}.acl`
  if (!inside || url.username || url.password || climbs(raw.replace(/^[a-z]+:\/\/[^/]*/i, '').split(/[?#]/)[0])) {
    throw new OutOfScope(`Refused ${raw}: it is outside ${scope}`)
  }
  return url.href
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
}

async function send(session: Fetch, url: string, scope: string, init: RequestInit | undefined, signal: AbortSignal): Promise<Response> {
  if (signal.aborted) throw cancelled()
  // A redirect could lead out of the scope, and would then take the login's proof along.
  const reading = !init?.method || /^(GET|HEAD)$/i.test(init.method)
  const response = await session(url, { ...init, signal, redirect: 'error', ...(reading ? { cache: 'no-cache' as const } : {}) })
  if (response.url) resolveInScope(response.url, scope)
  return response
}

/** Reads below `root` (or the one document `root` and its access rules) and nothing else. */
export function readOnly(root: string, session: Fetch, signal: AbortSignal): Fetch {
  const scope = new URL(root).href
  return async (input, init) => {
    const url = resolveInScope(input, scope)
    const method = methodOf(input, init)
    if (method !== 'GET' && method !== 'HEAD') throw new OutOfScope(`Refused ${method} ${url}`)
    return send(session, url, scope, init, signal)
  }
}

/**
 * Adds new things below `folder`. Nothing that exists is replaced. Access rules come before what
 * they protect, so they are written for what does not exist yet, for what this copy created, and
 * for an empty folder without rules (an interrupted copy leaves those): an old rule from an archive
 * must not open or lock something that was in the pod before.
 */
export function addOnly(folder: string, session: Fetch, signal: AbortSignal, plan?: Plan): Guarded {
  const scope = new URL(folder).href
  if (!scope.endsWith('/')) throw new OutOfScope(`${folder} is not a folder`)
  const created = new Set<string>()
  const unsure = new Set<string>()
  const present = new Set<string>()
  const exists = () => new Response(null, { status: 412, statusText: 'Already exists' })
  const missing = (r: Response) => r.status === 404 || r.status === 410
  const get = (url: string, init?: RequestInit) => send(session, url, scope, init, signal)
  const isNew = async (subject: string) => {
    if (created.has(subject) || missing(await get(subject, { method: 'HEAD' }))) return true
    return !!plan && subject.endsWith('/') && plan.empty(await get(subject, { headers: { accept: 'text/turtle' } }), subject)
  }
  return {
    created,
    unsure,
    present,
    fetch: async (input, init) => {
      const url = resolveInScope(input, scope)
      const method = methodOf(input, init)
      const rules = url.endsWith('.acl')
      if (method === 'GET' || method === 'HEAD') {
        const r = await get(url, init)
        if (rules && r.ok && !created.has(url)) present.add(url)
        return r
      }
      if (method !== 'PUT' || new Headers(init?.headers).get('if-none-match') !== '*') throw new OutOfScope(`Refused ${method} ${url}: only new files may be written`)
      if (plan) {
        const rule = plan.rules.get(url)
        const agreed = rule !== undefined || (!rules && plan.items.has(url))
        if (!agreed || (rule === false && plan.opens(await new Response(init?.body).text(), url))) {
          throw new OutOfScope(`Refused ${url}: the archive changed after it was checked`)
        }
      }
      // Not every server honours If-None-Match, so look first.
      const now = await get(url, { method: 'HEAD' })
      if (now.ok) return exists()
      if (!missing(now)) return now
      if (rules && !(await isNew(url.slice(0, -4)))) return exists()
      unsure.add(url)
      const put = await get(url, init)
      unsure.delete(url)
      if (put.ok) created.add(url)
      return put
    },
  }
}
