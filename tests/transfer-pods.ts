/** Two in-memory pods with logins, and ways to look at them as a stranger. */
import { openPod } from '../../zeroth-pod/test/helpers.ts'
import { strict, type Fetch, type Login } from '../src/features/transfer/login'

export const A = 'https://a.example/me/'
export const B = 'https://b.example/me/'
export const ANN = `${A}profile/card#me`
export const BOB = `${B}profile/card#me`

export type Pod = Awaited<ReturnType<typeof openPod>>
export const text = (body: string, type = 'text/plain') => ({ method: 'PUT', headers: { 'content-type': type }, body })
export const ttl = (body: string) => text(body, 'text/turtle')
export const PUBLIC = 'acl:agentClass <http://xmlns.com/foaf/0.1/Agent>'
export const rules = (subject: string, owner: string, ...readers: string[]) => ttl(`@prefix acl: <http://www.w3.org/ns/auth/acl#>.
<#owner> a acl:Authorization; acl:agent <${owner}>; acl:accessTo <${subject}>; ${subject.endsWith('/') ? `acl:default <${subject}>;` : ''} acl:mode acl:Read, acl:Write, acl:Control.
${readers.map((r, i) => `<#r${i}> a acl:Authorization; ${r}; acl:accessTo <${subject}>; ${subject.endsWith('/') ? `acl:default <${subject}>;` : ''} acl:mode acl:Read.`).join('\n')}`)

/** Something that happens at a request: return a response to answer instead of the pod. */
export type Hook = (method: string, url: string, next: () => Promise<Response>) => Promise<Response | void> | Response | void

export async function side(base: string, webId: string) {
  const pod = await openPod(undefined, base, webId)
  const log: string[] = []
  const s = { pod, log, hook: undefined as Hook | undefined, loggedIn: true, login: undefined as unknown as Login }
  const send: Fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    init?.signal?.throwIfAborted()
    const { signal: _, cache: _c, ...rest } = init ?? {}
    const note = () => { init?.signal?.throwIfAborted(); if (method !== 'GET' && method !== 'HEAD') log.push(`${method} ${url.slice(base.length)}`) }
    let sent = false
    const next = () => {
      sent = true
      note()
      return pod.fetch(url, rest) as Promise<Response>
    }
    const instead = await s.hook?.(method, url, next)
    if (instead && !sent) note()
    return instead ?? next()
  }
  s.login = strict(webId, send, (u) => s.loggedIn && u.startsWith(new URL('/', base).href))
  return Object.assign(s, {
    put: async (path: string, init: RequestInit) => { const r = await pod.fetch(base + path, init); if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`) },
    text: async (path: string) => (await pod.fetch(base + path)).text(),
    status: async (path: string) => (await pod.fetch(base + path)).status,
    stranger: async (path: string) => (await pod.fetch(base + path, { as: null } as RequestInit)).status,
    del: async (path: string) => pod.fetch(base + path, { method: 'DELETE' }),
  })
}
export type Side = Awaited<ReturnType<typeof side>>
export const live = () => new AbortController().signal
