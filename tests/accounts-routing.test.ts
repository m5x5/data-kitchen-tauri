import { describe, expect, it } from 'vitest'
import { ANONYMOUS, isInside, mayServe, normalizeLocations, podPrefix, podRootOfWebId, resolveAccount, uniquePods, type Account } from '../src/features/accounts/routing'

const acc = (webId: string, pods: string[], status: Account['status'] = 'ready'): Account => ({ webId, issuer: 'https://idp.example/', pods, status, rememberedId: 'x', session: false })
const A = 'https://pod.example/alice/profile/card#me'
const B = 'https://pod.example/bob/profile/card#me'
const alice = acc(A, ['https://pod.example/alice/', 'http://127.0.0.1:5000/'])
const bob = acc(B, ['https://pod.example/bob/', 'http://127.0.0.1:5000/'])
const who = (url: string, locs = normalizeLocations([]), active: string | null = null, list = [alice, bob]) => resolveAccount(url, list, locs, active)?.webId ?? null

describe('which account answers which pod', () => {
  it('uses the account the pod belongs to, and nobody elsewhere', () => {
    expect(who('https://pod.example/alice/x.ttl#a')).toBe(A)
    expect(who('https://pod.example/bob/')).toBe(B)
    expect(who('https://pod.example/bob')).toBe(B)
    for (const u of ['https://pod.example/', 'https://pod.example/alicex/', 'https://pod.example/alice/../carol/', 'http://pod.example/alice/', 'https://pod.example:8443/alice/', 'https://pod.example.evil.test/alice/', 'https://pod.example@evil.test/alice/', 'https://dbpedia.org/', 'kitchen:start', 'nonsense']) expect(who(u), u).toBeNull()
  })
  it('lets the active account answer a pod both may use', () => {
    expect(who('http://127.0.0.1:5000/me/')).toBe(A)
    expect(who('http://127.0.0.1:5000/me/', [], B)).toBe(B)
  })
  it('prefers explicit assignments, the longest first', () => {
    const l = normalizeLocations([{ uri: 'https://pod.example/alice/', account: B }, { uri: 'https://pod.example/alice/public/', account: ANONYMOUS }, { uri: 'https://pod.example/alice/private/', account: A }])
    expect(who('https://pod.example/alice/x', l)).toBe(B)
    expect(who('https://pod.example/alice/public/x', l)).toBeNull()
    expect(who('https://pod.example/alice/private/x', l)).toBe(A)
    const root = normalizeLocations([{ uri: 'https://pod.example/', account: B }])
    expect(who('https://pod.example/alice/x', root)).toBe(A)
    expect(who('https://pod.example/shared/x', root)).toBe(B)
  })
  it('never falls through to another account when the assigned one is logged out', () => {
    const l = normalizeLocations([{ uri: 'https://pod.example/alice/', account: B }])
    expect(who('https://pod.example/alice/x', l, null, [alice, { ...bob, status: 'signed-out' }])).toBeNull()
    expect(who('https://pod.example/alice/x', [], null, [{ ...alice, status: 'rejected' }, bob])).toBeNull()
  })
  it('fetchFor stays inside the chosen account', () => {
    expect(mayServe('https://pod.example/alice/x', alice, [])).toBe(true)
    expect(mayServe('https://pod.example/bob/x', alice, [])).toBe(false)
    expect(mayServe('https://pod.example/alice/x', alice, normalizeLocations([{ uri: 'https://pod.example/alice/', account: B }]))).toBe(false)
    expect(mayServe('https://pod.example/alice/x', { ...alice, status: 'signed-out' }, [])).toBe(false)
  })
})

describe('pod addresses', () => {
  it('normalises and refuses unsafe ones', () => {
    expect(podPrefix('https://pod.example/alice')).toBe('https://pod.example/alice/')
    expect(podPrefix('http://localhost:3000')).toBe('http://localhost:3000/')
    for (const u of ['http://pod.example/', 'ftp://pod.example/', 'https://a:b@pod.example/', 'x']) expect(() => podPrefix(u), u).toThrow()
    expect(isInside('https://u:p@pod.example/alice/', 'https://pod.example/alice/')).toBe(false)
    expect(uniquePods(['https://a.example', 'https://a.example/', null, 'http://b.example/'])).toEqual(['https://a.example/'])
  })
  it('derives a pod from a WebID only when that is certain', () => {
    expect(podRootOfWebId(A)).toBe('https://pod.example/alice/')
    expect(podRootOfWebId('https://alice.example/#me')).toBe('https://alice.example/')
    expect(podRootOfWebId('https://id.example/alice')).toBeNull()
  })
  it('reads the stored list defensively', () => {
    expect(normalizeLocations('x')).toEqual([])
    expect(normalizeLocations([null, { uri: 'http://evil.example/' }, { uri: 'https://a.example/x' }, { uri: 'https://a.example/x/', name: 'twice' }, { uri: 'https://b.example/', name: ' B ', account: 'https://b.example/#me' }])).toEqual([
      { uri: 'https://a.example/x/', name: 'a.example/x' },
      { uri: 'https://b.example/', name: 'B', account: 'https://b.example/#me' },
    ])
  })
})
