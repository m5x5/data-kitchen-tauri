import { describe, expect, it } from 'vitest'
import { contractUri, expandUri, internalPage, parentUri, shortTitle } from '../src/core/uri'

const opts = { localBase: 'http://127.0.0.1:47392/', remoteBase: 'https://pod.example/alice/', home: 'https://pod.example/alice/' }
const ok = (s: string, o = opts) => {
  const r = expandUri(s, o)
  if (!r.ok) throw new Error(r.error)
  return r.uri
}

describe('expandUri', () => {
  it('expands ./ to the local pod base', () => {
    expect(ok('./')).toBe('http://127.0.0.1:47392/')
    expect(ok('./public/')).toBe('http://127.0.0.1:47392/public/')
    expect(ok('.')).toBe('http://127.0.0.1:47392/')
    expect(ok('./a b.ttl')).toBe('http://127.0.0.1:47392/a%20b.ttl')
  })
  it('handles a local base without trailing slash', () => {
    expect(ok('./x', { ...opts, localBase: 'http://127.0.0.1:47392/pod' })).toBe('http://127.0.0.1:47392/pod/x')
  })
  it('fails for ./ when no local pod runs', () => {
    const r = expandUri('./x', { ...opts, localBase: null })
    expect(r.ok).toBe(false)
  })
  it('expands / to the remote base', () => {
    expect(ok('/profile/card#me')).toBe('https://pod.example/alice/profile/card#me')
    expect(ok('/')).toBe('https://pod.example/alice/')
    expect(expandUri('/x', { ...opts, remoteBase: '' }).ok).toBe(false)
  })
  it('expands ~ to home', () => {
    expect(ok('~')).toBe('https://pod.example/alice/')
    expect(ok('~/settings/')).toBe('https://pod.example/alice/settings/')
  })
  it('expands @prefix and @prefix:term', () => {
    expect(ok('@foaf:Person')).toBe('http://xmlns.com/foaf/0.1/Person')
    expect(ok('@ldp')).toBe('http://www.w3.org/ns/ldp')
    expect(ok('@FOAF:name')).toBe('http://xmlns.com/foaf/0.1/name')
    expect(expandUri('@nope:x', opts).ok).toBe(false)
  })
  it('adds a scheme to host-like input', () => {
    expect(ok('dbpedia.org/resource/Berlin')).toBe('https://dbpedia.org/resource/Berlin')
    expect(ok('localhost:8080/x')).toBe('http://localhost:8080/x')
    expect(ok('127.0.0.1:3000')).toBe('http://127.0.0.1:3000/')
    expect(ok('//example.org/a')).toBe('https://example.org/a')
  })
  it('keeps full http(s) URIs and normalizes them', () => {
    expect(ok('http://dbpedia.org/resource/Tim_Berners-Lee')).toBe('http://dbpedia.org/resource/Tim_Berners-Lee')
    expect(ok('  https://Example.org  ')).toBe('https://example.org/')
  })
  it('rejects other schemes and garbage', () => {
    expect(expandUri('file:///etc/passwd', opts).ok).toBe(false)
    expect(expandUri('javascript:alert(1)', opts).ok).toBe(false)
    expect(expandUri('hello world', opts).ok).toBe(false)
    expect(expandUri('', opts).ok).toBe(false)
  })
  it('accepts internal pages', () => {
    expect(ok('kitchen:settings')).toBe('kitchen:settings')
    expect(expandUri('kitchen:nope', opts).ok).toBe(false)
    expect(internalPage('kitchen:help')).toBe('help')
    expect(internalPage('https://x/')).toBe(null)
  })
})

describe('parentUri', () => {
  it('goes up one container', () => {
    expect(parentUri('https://p.example/a/b/c.ttl#x')).toBe('https://p.example/a/b/')
    expect(parentUri('https://p.example/a/b/')).toBe('https://p.example/a/')
    expect(parentUri('https://p.example/a')).toBe('https://p.example/')
    expect(parentUri('https://p.example/')).toBe(null)
    expect(parentUri('kitchen:settings')).toBe(null)
  })
})

describe('titles', () => {
  it('shortTitle', () => {
    expect(shortTitle('https://p.example/a/b/')).toBe('b/')
    expect(shortTitle('https://p.example/profile/card#me')).toBe('me')
    expect(shortTitle('https://p.example/')).toBe('p.example')
    expect(shortTitle('kitchen:start')).toBe('New Tab')
  })
  it('contractUri', () => {
    expect(contractUri('http://127.0.0.1:47392/public/x', 'http://127.0.0.1:47392/')).toBe('./public/x')
    expect(contractUri('https://other/x', 'http://127.0.0.1:47392/')).toBe('https://other/x')
  })
})
