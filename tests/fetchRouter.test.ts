import { describe, expect, it, vi } from 'vitest'
import { canProxy, createRoutedFetch, isPrivateHost, isPublicDiscovery, responseFromPayload } from '../src/core/fetchRouter'

const ok = (body = 'ok') => new Response(body, { status: 200 })

describe('fetch routing', () => {
  it('uses the session fetch when it works', async () => {
    const primary = vi.fn(async () => ok('direct'))
    const proxy = vi.fn(async () => ok('proxy'))
    const f = createRoutedFetch({ primary, proxy })
    expect(await (await f('https://pod.example/x')).text()).toBe('direct')
    expect(proxy).not.toHaveBeenCalled()
  })

  it('does not proxy HTTP errors (401/404 come back as they are)', async () => {
    const primary = vi.fn(async () => new Response('no', { status: 401 }))
    const proxy = vi.fn(async () => ok())
    const f = createRoutedFetch({ primary, proxy })
    expect((await f('https://pod.example/private')).status).toBe(401)
    expect(proxy).not.toHaveBeenCalled()
  })

  it('retries a failed GET (CORS) through the proxy and remembers the origin', async () => {
    const primary = vi.fn(async () => { throw new TypeError('Load failed') })
    const proxy = vi.fn(async () => ok('proxied'))
    const f = createRoutedFetch({ primary, proxy })
    const r = await f('http://dbpedia.org/resource/Berlin', { headers: { Accept: 'text/turtle' } })
    expect(await r.text()).toBe('proxied')
    expect(proxy).toHaveBeenCalledWith('http://dbpedia.org/resource/Berlin', { method: 'GET', accept: 'text/turtle' })
    await f('http://dbpedia.org/resource/Paris')
    expect(primary).toHaveBeenCalledTimes(1) // second request skipped the direct attempt
    expect(f.proxiedOrigins.has('http://dbpedia.org')).toBe(true)
    expect(f.stats.proxied).toBe(2)
  })

  it('never proxies writes, authorized requests or private hosts', async () => {
    const err = new TypeError('Load failed')
    const primary = vi.fn(async () => { throw err })
    const proxy = vi.fn(async () => ok())
    const f = createRoutedFetch({ primary, proxy })
    await expect(f('https://pod.example/x', { method: 'PUT', body: 'x' })).rejects.toBe(err)
    await expect(f('https://pod.example/x', { headers: { Authorization: 'DPoP abc' } })).rejects.toBe(err)
    await expect(f('http://127.0.0.1:47392/x')).rejects.toBe(err)
    await expect(f('http://192.168.1.5/x')).rejects.toBe(err)
    expect(proxy).not.toHaveBeenCalled()
  })

  it('can be switched off', async () => {
    const err = new TypeError('Load failed')
    const f = createRoutedFetch({ primary: async () => { throw err }, proxy: async () => ok(), enabled: () => false })
    await expect(f('https://x.example/')).rejects.toBe(err)
  })

  it('rethrows the original error when the proxy fails too', async () => {
    const err = new TypeError('Load failed')
    const f = createRoutedFetch({ primary: async () => { throw err }, proxy: async () => { throw new Error('502') } })
    await expect(f('https://x.example/')).rejects.toBe(err)
    expect(f.proxiedOrigins.size).toBe(0)
  })

  it('canProxy rules', () => {
    expect(canProxy('https://a.example/')).toBe(true)
    expect(canProxy('https://a.example/', { method: 'HEAD' })).toBe(true)
    expect(canProxy('https://a.example/', { method: 'POST' })).toBe(false)
    expect(canProxy('ftp://a.example/')).toBe(false)
    expect(canProxy(new Request('https://a.example/', { method: 'DELETE' }))).toBe(false)
    expect(canProxy(new URL('https://a.example/'))).toBe(true)
  })

  it('isPrivateHost', () => {
    for (const h of ['localhost', 'x.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.1.1', '::1', '[::1]', 'fd12::1', 'printer.local'])
      expect(isPrivateHost(h), h).toBe(true)
    for (const h of ['dbpedia.org', '172.32.0.1', '8.8.8.8', 'box.tail1234.ts.net'])
      expect(isPrivateHost(h), h).toBe(false)
  })

  it('builds a Response from the Rust payload', async () => {
    const r = responseFromPayload({ url: 'http://x/final', status: 200, statusText: 'OK', headers: [['content-type', 'text/turtle']], bodyBase64: btoa('<a> <b> <c>.') })
    expect(r.status).toBe(200)
    expect(r.url).toBe('http://x/final')
    expect(r.headers.get('content-type')).toBe('text/turtle')
    expect(r.headers.get('x-data-kitchen-proxied')).toBe('1')
    expect(await r.text()).toBe('<a> <b> <c>.')
    expect(responseFromPayload({ url: 'u', status: 304, statusText: '', headers: [], bodyBase64: '' }).status).toBe(304)
  })
})

describe('feature fetch routes', () => {
  const POD = 'http://127.0.0.1:47392'
  const IDP = 'https://idp.example'
  const mk = () => {
    const primary = vi.fn(async (input: RequestInfo | URL) => new Response('primary ' + String(input)))
    const r = createRoutedFetch({ primary, proxy: vi.fn(), protectedOrigins: () => [POD + '/', IDP + '/'] })
    return { r, primary }
  }
  const route = (scopes: string[], owns?: (u: URL) => boolean) => ({
    id: 'zeroth', scopes, owns, fetch: vi.fn(async (input: RequestInfo | URL) => new Response('route ' + String(input))),
  })

  it('serves owned URLs inside its scopes before primary', async () => {
    const { r, primary } = mk()
    const z = route(['https://pod.example/alice/', 'zeroth://local'], (u) => !u.pathname.endsWith('.skip'))
    r.addRoute(z)
    expect(await (await r('https://pod.example/alice/notes.ttl')).text()).toBe('route https://pod.example/alice/notes.ttl')
    expect(await (await r('zeroth://local/x')).text()).toBe('route zeroth://local/x')
    // outside the scope, or not owned → primary
    await r('https://pod.example/bob/notes.ttl')
    await r('https://pod.example/alice/a.skip')
    await r('https://pod.example/alice/../bob/x') // normalised to /bob/x
    expect(primary).toHaveBeenCalledTimes(3)
    expect(r.stats.routed).toBe(2)
    expect(r.routes()).toEqual([{ id: 'zeroth', scopes: ['https://pod.example/alice/', 'zeroth://local/'] }])
  })

  it('refuses protected origins and bad scopes at registration', () => {
    const { r } = mk()
    expect(() => r.addRoute(route([POD + '/me/']))).toThrow(/may not serve/)
    expect(() => r.addRoute(route([IDP]))).toThrow(/may not serve/)
    expect(() => r.addRoute(route(['file:///Users/']))).toThrow(/cannot be routed/)
    expect(() => r.addRoute(route(['https://pod.example/alice']))).toThrow(/end with/)
    expect(() => r.addRoute(route(['https://pod.example/?q=1']))).toThrow(/query/)
    expect(() => r.addRoute(route([]))).toThrow(/no scopes/)
  })

  it('never routes a protected origin even if it became protected later', async () => {
    let prot: string[] = []
    const primary = vi.fn(async () => new Response('primary'))
    const r = createRoutedFetch({ primary, proxy: vi.fn(), protectedOrigins: () => prot })
    const z = route(['http://127.0.0.1:5000/'])
    r.addRoute(z)
    expect(await (await r('http://127.0.0.1:5000/a')).text()).toContain('route')
    prot = ['http://127.0.0.1:5000'] // e.g. the local pod moved to this port
    expect(await (await r('http://127.0.0.1:5000/a')).text()).toBe('primary')
  })

  it('can be removed and rejects duplicate ids; a throwing owns() falls through', async () => {
    const { r, primary } = mk()
    const off = r.addRoute(route(['https://pod.example/'], () => { throw new Error('boom') }))
    expect(() => r.addRoute(route(['https://other.example/']))).toThrow(/already/)
    await r('https://pod.example/x')
    expect(primary).toHaveBeenCalledOnce()
    off()
    expect(r.routes()).toEqual([])
  })
})

describe('public discovery documents', () => {
  it('fetch /.well-known/solid without session headers and stop repeating failures', async () => {
    const primary = vi.fn(async () => new Response('primary'))
    const plain = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers as HeadersInit)
      expect(h.has('authorization')).toBe(false)
      expect(h.has('dpop')).toBe(false)
      expect(init?.credentials).toBe('omit')
      expect([...h.keys()]).toEqual(['accept']) // safelisted only: no preflight
      expect(h.get('accept')!.length).toBeLessThanOrEqual(128)
      return new Response('{}', { headers: { 'content-type': 'application/ld+json' } })
    })
    const r = createRoutedFetch({ primary, proxy: vi.fn(), plain })
    const res = await r('https://pod.example/.well-known/solid', { headers: { Authorization: 'DPoP x', DPoP: 'y', Accept: 'application/ld+json' } })
    expect(res.status).toBe(200)
    expect(primary).not.toHaveBeenCalled()
    // other paths still use the session fetch
    await r('https://pod.example/.well-known/solid/x')
    expect(primary).toHaveBeenCalledOnce()

    const failing = vi.fn(async () => { throw new TypeError('Load failed') })
    const r2 = createRoutedFetch({ primary, proxy: vi.fn(), plain: failing })
    await expect(r2('https://bad.example/.well-known/solid')).rejects.toThrow('Load failed')
    await expect(r2('https://bad.example/.well-known/solid')).rejects.toThrow('Load failed')
    expect(failing).toHaveBeenCalledOnce()
    // writes are never treated as discovery
    expect(isPublicDiscovery('https://x/.well-known/solid', 'PUT')).toBe(false)
  })
})

describe('responses rebuilt from relayed data', () => {
  it('give no body for 204, 205 and 304 (a successful PATCH answers 205)', async () => {
    for (const status of [204, 205, 304]) {
      const r = responseFromPayload({ url: 'https://p/x', status, statusText: '', headers: [], bodyBase64: btoa('ignored') })
      expect(r.status).toBe(status)
      expect(await r.text()).toBe('')
    }
    expect(responseFromPayload({ url: 'https://p/x', status: 101, statusText: '', headers: [], bodyBase64: '' }).status).toBe(502)
  })
})
