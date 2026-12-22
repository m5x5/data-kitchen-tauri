import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
const mem = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) })

import { Accounts, type RememberedLogin } from '../src/features/accounts/accounts'

const A = 'https://pod.example/alice/profile/card#me'
const B = 'https://pod.example/bob/profile/card#me'
const login = (webId: string, pod: string, status: RememberedLogin['status'] = 'ready'): RememberedLogin => ({ id: pod, webId, issuer: 'https://pod.example/', email: 'x@example.org', pods: [pod], createdAt: 1, status, message: null })

let list: RememberedLogin[]
let acc: Accounts
const session = vi.fn(async () => new Response('session'))
const plain = vi.fn(async () => new Response('plain'))
const onChange = vi.fn()

beforeEach(async () => {
  vi.clearAllMocks()
  mem.clear()
  list = [login(A, 'https://pod.example/alice/'), login(B, 'https://pod.example/bob/')]
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'accounts_fetch') return { url: 'https://pod.example/alice/x', status: 200, statusText: 'OK', headers: [], bodyBase64: btoa('app') }
    return list
  })
  acc = new Accounts()
  acc.attach({ sessionFetch: session, plain, storagesOf: async () => [], onChange })
  await acc.signIn('-')
  vi.clearAllMocks()
})
const text = async (r: Promise<Response>) => (await r).text()
const fetches = () => invoke.mock.calls.filter((c) => c[0] === 'accounts_fetch').map((c) => c[1])

describe('accounts', () => {
  it('routes each address to its account and the rest without a login', async () => {
    expect(await text(acc.fetch('https://pod.example/alice/x'))).toBe('app')
    expect(await text(acc.fetch(new Request('https://pod.example/bob/x', { method: 'PUT', body: 'hé', headers: { 'content-type': 'text/turtle' } })))).toBe('app')
    expect(await text(acc.fetch('https://dbpedia.org/x'))).toBe('plain')
    expect(await text(acc.fetch('https://pod.example/alice/x', { credentials: 'omit' }))).toBe('plain')
    expect(fetches().map((f) => [f.id, f.method, f.bodyBase64])).toEqual([['https://pod.example/alice/', 'GET', null], ['https://pod.example/bob/', 'PUT', 'aMOp']])
    expect(session).not.toHaveBeenCalled()
  })
  it('fetchFor reads elsewhere without a login and refuses writes there', async () => {
    const f = acc.fetchFor(A)
    expect(await text(f('https://pod.example/alice/x'))).toBe('app')
    expect(await text(f('https://pod.example/bob/x'))).toBe('plain')
    await expect(f('https://pod.example/bob/x', { method: 'DELETE' })).rejects.toThrow('not in a pod assigned')
    await expect(acc.fetchFor('https://nobody.example/#me')('https://x.example/', { method: 'PUT' })).rejects.toThrow('not logged in')
  })
  it('limits the page session to its own pods', async () => {
    const C = 'https://c.example/profile/card#me'
    acc.setSession(C, 'https://c.example/')
    expect(acc.list().map((a) => [a.webId, a.session])).toEqual([[A, false], [B, false], [C, true]])
    expect(await text(acc.sessionFetch('https://c.example/x'))).toBe('session')
    expect(await text(acc.sessionFetch('https://dbpedia.org/x'))).toBe('plain')
    expect(await text(acc.fetch('https://c.example/x'))).toBe('session')
    acc.setSession(null, null)
    expect(await text(acc.fetch('https://c.example/x'))).toBe('plain')
  })
  it('switches the active account and reports pods whose login is gone', async () => {
    expect(acc.active()?.webId).toBe(A)
    acc.setActive(B)
    expect(acc.active()?.webId).toBe(B)
    expect(onChange).toHaveBeenLastCalledWith({ active: true, lost: [] })
    list = [login(A, 'https://pod.example/alice/'), login(B, 'https://pod.example/bob/', 'signed-out')]
    await acc.signOut('-')
    expect(acc.active()?.webId).toBe(A)
    expect(onChange).toHaveBeenLastCalledWith({ active: true, lost: ['https://pod.example/bob/'] })
    expect(await text(acc.fetch('https://pod.example/bob/x'))).toBe('plain')
  })
  it('does not save an assignment the user refused in the system dialog', async () => {
    invoke.mockImplementation(async (cmd: string) => { if (cmd === 'accounts_add_pod') throw 'Not allowed'; return list })
    await expect(acc.assign('https://other.example/', A)).rejects.toBe('Not allowed')
    expect(acc.explicit('https://other.example/x')).toBeNull()
  })
})
