import { describe, expect, it } from 'vitest'
import * as $rdf from 'rdflib'
import { discover, filterIssuers, issuersFromTriples, normalizeInput, probeIssuer, type Triple } from '../src/core/issuer'

const parse = (text: string, base: string, ct: string): Triple[] => {
  const g = $rdf.graph()
  $rdf.parse(text, g, base, ct)
  return g.statements.map((s) => ({ subject: s.subject.value, predicate: s.predicate.value, object: s.object.value }))
}

function fakeFetch(routes: Record<string, { status?: number; body: string; type?: string } | Error>) {
  const calls: string[] = []
  const f = async (url: string) => {
    calls.push(url)
    const r = routes[url]
    if (r instanceof Error) throw r
    if (!r) return new Response('not found', { status: 404 })
    return new Response(r.body, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/turtle' } })
  }
  return Object.assign(f, { calls })
}

const OIDC = (iss: string) => ({ body: JSON.stringify({ issuer: iss, authorization_endpoint: iss + '.oidc/auth' }), type: 'application/json' })

describe('issuer discovery', () => {
  it('normalizes input', () => {
    expect(normalizeInput('solidcommunity.net')).toBe('https://solidcommunity.net/')
    expect(normalizeInput('localhost:3000')).toBe('http://localhost:3000/')
    expect(() => normalizeInput('  ')).toThrow()
  })

  it('recognizes an issuer by its openid-configuration', async () => {
    const f = fakeFetch({ 'https://idp.example/.well-known/openid-configuration': OIDC('https://idp.example/') })
    expect(await discover('idp.example', { fetch: f, parse })).toEqual({ kind: 'issuer', issuer: 'https://idp.example/' })
  })

  it('reads solid:oidcIssuer from a WebID profile', async () => {
    const card = `@prefix solid: <http://www.w3.org/ns/solid/terms#>. @prefix foaf: <http://xmlns.com/foaf/0.1/>.
      <> foaf:primaryTopic <#me>. <#me> solid:oidcIssuer <https://idp.example/>, <https://idp2.example/>.`
    const f = fakeFetch({ 'https://alice.example/profile/card': { body: card } })
    const d = await discover('https://alice.example/profile/card#me', { fetch: f, parse })
    expect(d).toEqual({ kind: 'webid', webId: 'https://alice.example/profile/card#me', issuers: ['https://idp.example/', 'https://idp2.example/'] })
    // the WebID document is fetched without fragment, and no openid probe is made for WebIDs
    expect(f.calls).toEqual(['https://alice.example/profile/card'])
  })

  it('uses foaf:primaryTopic when given a profile document URL without fragment', async () => {
    const card = `<> <http://xmlns.com/foaf/0.1/primaryTopic> <#i>. <#i> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://idp.example/>.`
    const f = fakeFetch({ 'https://bob.example/profile/card': { body: card } })
    const d = await discover('bob.example/profile/card', { fetch: f, parse })
    expect(d).toEqual({ kind: 'webid', webId: 'https://bob.example/profile/card#i', issuers: ['https://idp.example/'] })
  })

  it('falls back to WebID when the openid probe fails', async () => {
    const card = `<#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://idp.example/>.`
    const f = fakeFetch({ 'https://carol.example/': { body: card } })
    const d = await discover('https://carol.example/', { fetch: f, parse })
    expect(d.kind).toBe('webid')
  })

  it('reports helpful errors', async () => {
    await expect(discover('https://x.example/profile/card#me', { fetch: fakeFetch({}), parse })).rejects.toThrow(/HTTP 404/)
    const f = fakeFetch({ 'https://y.example/card': { body: '<#me> <http://xmlns.com/foaf/0.1/name> "Y".' } })
    await expect(discover('https://y.example/card#me', { fetch: f, parse })).rejects.toThrow(/names no identity provider/)
    const f2 = fakeFetch({ 'https://z.example/card': new TypeError('Load failed') })
    await expect(discover('https://z.example/card#me', { fetch: f2, parse })).rejects.toThrow(/Could not reach/)
  })

  it('probeIssuer ignores JSON that is not an OIDC config', async () => {
    const f = fakeFetch({ 'https://n.example/.well-known/openid-configuration': { body: '{"a":1}', type: 'application/json' } })
    expect(await probeIssuer('https://n.example/', { fetch: f })).toBe(null)
  })

  it('issuersFromTriples picks the right subject', () => {
    const t = [
      { subject: 'https://a/card#other', predicate: 'http://www.w3.org/ns/solid/terms#oidcIssuer', object: 'https://evil/' },
      { subject: 'https://a/card#me', predicate: 'http://www.w3.org/ns/solid/terms#oidcIssuer', object: 'https://good/' },
    ]
    expect(issuersFromTriples(t, 'https://a/card#me')).toEqual(['https://good/'])
  })

  it('filters the provider list', () => {
    const list = [{ name: 'MacBook', uri: 'https://m:3102/' }, { name: 'solidcommunity.net', uri: 'https://solidcommunity.net/' }]
    expect(filterIssuers(list, 'mac').length).toBe(1)
    expect(filterIssuers(list, 'COMMUNITY')[0].name).toBe('solidcommunity.net')
    expect(filterIssuers(list, '').length).toBe(2)
  })
})
