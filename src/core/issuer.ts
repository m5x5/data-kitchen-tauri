/**
 * Identity provider discovery for the login dialog. The user may type
 *   - an issuer URL ("https://solidcommunity.net", "login.example:3102"), or
 *   - a WebID ("https://alice.example/profile/card#me"): the issuer is then read from
 *     the profile's solid:oidcIssuer (Solid-OIDC §3, WebID Profile).
 */
export const SOLID_OIDC_ISSUER = 'http://www.w3.org/ns/solid/terms#oidcIssuer'
export const FOAF_PRIMARY_TOPIC = 'http://xmlns.com/foaf/0.1/primaryTopic'

export interface Triple {
  subject: string
  predicate: string
  object: string
}

export interface DiscoverDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /** Parse an RDF document into triples (rdflib in the app). */
  parse: (text: string, baseUri: string, contentType: string) => Promise<Triple[]> | Triple[]
}

export type Discovery =
  | { kind: 'issuer'; issuer: string }
  | { kind: 'webid'; webId: string; issuers: string[] }

export function normalizeInput(raw: string): string {
  let s = raw.trim()
  if (!s) throw new Error('Enter an identity provider or WebID')
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(s) ? 'http://' : 'https://') + s
  const u = new URL(s)
  return u.href
}

function stripSlash(s: string): string {
  return s.replace(/\/+$/, '')
}

/** Fetch "<issuer>/.well-known/openid-configuration"; returns the issuer it declares, or null. */
export async function probeIssuer(candidate: string, deps: Pick<DiscoverDeps, 'fetch'>): Promise<string | null> {
  let url: string
  try {
    const u = new URL(candidate)
    u.hash = ''
    u.search = ''
    url = stripSlash(u.href) + '/.well-known/openid-configuration'
  } catch {
    return null
  }
  try {
    const res = await deps.fetch(url, { headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const json = await res.json()
    if (json && typeof json.issuer === 'string' && json.issuer && typeof json.authorization_endpoint === 'string') {
      return json.issuer
    }
    return null
  } catch {
    return null
  }
}

export function issuersFromTriples(triples: Triple[], webId: string): string[] {
  const doc = webId.split('#')[0]
  let subjects = [webId]
  if (!webId.includes('#')) {
    // A profile document URL was given: use its primary topic, else "#me".
    const topic = triples.find((t) => t.subject === doc && t.predicate === FOAF_PRIMARY_TOPIC)
    subjects = topic ? [topic.object] : [doc + '#me', doc]
  }
  for (const s of subjects) {
    const found = triples.filter((t) => t.subject === s && t.predicate === SOLID_OIDC_ISSUER).map((t) => t.object)
    if (found.length) return [...new Set(found)]
  }
  return []
}

export async function discover(raw: string, deps: DiscoverDeps): Promise<Discovery> {
  const input = normalizeInput(raw)
  const looksLikeWebId = input.includes('#') || /\/profile\/card$/.test(input.split('#')[0])

  if (!looksLikeWebId) {
    const issuer = await probeIssuer(input, deps)
    if (issuer) return { kind: 'issuer', issuer }
  }

  // Treat as WebID / profile document.
  const doc = input.split('#')[0]
  let res: Response
  try {
    res = await deps.fetch(doc, { headers: { Accept: 'text/turtle, application/ld+json;q=0.9, */*;q=0.1' } })
  } catch (e) {
    throw new Error(`Could not reach ${doc}: ${(e as Error).message}`)
  }
  if (!res.ok) {
    if (looksLikeWebId) throw new Error(`Could not read the profile ${doc} (HTTP ${res.status})`)
    throw new Error(`${input} is neither an identity provider nor a readable WebID (HTTP ${res.status})`)
  }
  const ct = (res.headers.get('content-type') || 'text/turtle').split(';')[0].trim()
  const text = await res.text()
  let triples: Triple[]
  try {
    triples = await deps.parse(text, doc, ct)
  } catch (e) {
    throw new Error(`${doc} is not an RDF profile (${ct}): ${(e as Error).message}`)
  }
  const webId = input.includes('#') ? input : (triples.find((t) => t.subject === doc && t.predicate === FOAF_PRIMARY_TOPIC)?.object ?? doc + '#me')
  const issuers = issuersFromTriples(triples, input)
  if (!issuers.length) throw new Error(`The profile ${webId} names no identity provider (solid:oidcIssuer)`)
  return { kind: 'webid', webId, issuers }
}

/** Case-insensitive search over the provider list (name or URL). */
export function filterIssuers<T extends { name: string; uri: string }>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return list
  return list.filter((i) => i.name.toLowerCase().includes(q) || i.uri.toLowerCase().includes(q))
}
