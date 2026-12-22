import { describe, expect, it, vi } from 'vitest'
import { Store } from 'oxigraph'
import * as q from '../src/features/query/engine'
import { runQuery, type Deps } from '../src/features/query/run'
import type { WorkerReply, WorkerRequest } from '../src/features/query/worker'

/** The worker's work with the same engine (node build of oxigraph). */
async function runWorker(r: WorkerRequest): Promise<WorkerReply> {
  try {
    const s = new Store()
    for (const d of r.docs) {
      try { s.load(d.text, { format: d.format, base_iri: d.uri }) } catch (e) { return { ok: false, error: String((e as Error).message ?? e), doc: d.uri } }
    }
    const o = { base_iri: r.base, use_default_graph_as_union: true }
    const f = 'application/sparql-results+json'
    if (r.form === 'CONSTRUCT' || r.form === 'DESCRIBE') return { ok: true, triples: s.size, json: new Store(s.query(r.query, o) as any).query(q.ALL_TRIPLES, { results_format: f }) as string }
    return { ok: true, triples: s.size, json: s.query(r.query, { ...o, results_format: f }) as string }
  } catch (e) { return { ok: false, error: String((e as Error).message ?? e) } }
}
const files: Record<string, [string, string]> = {
  'https://pod.example/a.ttl': ['text/turtle; charset=utf-8', '@prefix : <#>. @prefix foaf: <http://xmlns.com/foaf/0.1/>. :me foaf:name "Ada"@en; foaf:knows <b.ttl#you>. '],
  'https://pod.example/b.jsonld': ['application/ld+json', '{"@id":"#you","http://xmlns.com/foaf/0.1/name":"Bob"}'],
  'https://pod.example/bad.ttl': ['text/turtle', 'this is not turtle'],
  'https://pod.example/x': ['text/html', '<p>hi</p>'],
  'https://pod.example/dir/': ['text/turtle', '@prefix ldp: <http://www.w3.org/ns/ldp#>. <> a ldp:Container; ldp:contains <one.ttl>, <two.ttl>, <broken.ttl>, <pic.jpg>, <sub/>.'],
  'https://pod.example/dir/one.ttl': ['text/turtle', '<#a> <http://xmlns.com/foaf/0.1/name> "One".'],
  'https://pod.example/dir/two.ttl': ['text/turtle', '<#b> <http://xmlns.com/foaf/0.1/name> "Two".'],
  'https://pod.example/dir/broken.ttl': ['text/turtle', '<<<'],
}
const answer = (u: string) => files[u] ? new Response(files[u][1], { headers: { 'content-type': files[u][0] } }) : new Response('', { status: u.includes('private') ? 401 : 404 })
function deps(over: Partial<Deps> = {}): Deps {
  return { session: vi.fn(async (u) => answer(u)), plain: vi.fn(async (u) => answer(u)), proxy: null, mayUseLogin: () => false, toNTriples: async () => { throw new Error('no') }, runWorker, ...over }
}
const go = (source: string, query: string, d = deps(), over = {}) => runQuery({ source, query, kind: 'auto', includeFiles: false, ...over }, d, new AbortController().signal)
const names = (o: any, v = 'name') => o.results.rows.map((r: any) => r[v]?.value).sort()

describe('query text', () => {
  it('finds the query form behind prologue, comments and strings', () => {
    expect(q.queryForm('# INSERT\nPREFIX a: <http://x/#insert>\nBASE <http://y/>\n select * {}')).toBe('SELECT')
    expect(q.queryForm('ASK { ?s ?p "DELETE" }')).toBe('ASK')
    expect(q.queryForm('PREFIX a: <http://x/> INSERT DATA { a:b a:c a:d }')).toBe('UPDATE')
    expect(q.queryForm('hello')).toBe('UNKNOWN')
    expect(q.queryForm('')).toBe('UNKNOWN')
  })
  it('declares only the known prefixes that are used and missing', () => {
    const out = q.withPrefixes('PREFIX foaf: <http://my/> SELECT * { :me foaf:name ?n; ldp:contains ?c; nope:x "dc:title" . <http://a:b/c> a ?t }', 'https://p/x#frag')
    expect(out).toContain('PREFIX : <https://p/x#>')
    expect(out).toContain('PREFIX ldp: <http://www.w3.org/ns/ldp#>')
    expect(out.match(/foaf: </g)).toHaveLength(1)
    expect(out).not.toMatch(/PREFIX (nope|dc|http):/)
    expect(q.withPrefixes('SELECT * {?s ?p ?o}', 'x')).toBe('SELECT * {?s ?p ?o}')
    expect(q.withPrefixes('SELECT * {?s foaf:knows/foaf:name ?o}', 'x')).toMatch(/^PREFIX foaf:/)
  })
  it('round-trips the page address', () => {
    expect(q.parseQueryUri(q.queryUri('https://a/?x=1&y=2', 'SELECT ?a {?a ?b "?&="}'))).toEqual({ source: 'https://a/?x=1&y=2', query: 'SELECT ?a {?a ?b "?&="}' })
    expect(q.parseQueryUri('kitchen:query')).toEqual({ source: '', query: '' })
  })
})

describe('display and export', () => {
  it('shortens like the original', () => {
    const o = { source: 'https://pod.example/a.ttl', localBase: 'http://127.0.0.1:1/me/', remoteBase: 'https://r.example/u/' }
    expect(q.shorten('https://pod.example/a.ttl#me', o)).toBe(':me')
    expect(q.shorten('http://127.0.0.1:1/me/public/', o)).toBe('./public/')
    expect(q.shorten('https://r.example/u/x', o)).toBe('/x')
    expect(q.shorten('http://xmlns.com/foaf/0.1/name', o)).toBe('foaf:name')
    expect(q.shorten('http://www.w3.org/1999/02/22-rdf-syntax-ns#type', o)).toBe('rdf:type')
    expect(q.shorten('http://www.w3.org/ns/iana/media-types/text/turtle#Resource', o)).toBe('text/turtle')
    expect(q.shorten('http://www.iana.org/assignments/link-relations/describedby', o)).toBe('link:describedby')
  })
  it('links web addresses only', () => {
    expect(q.isLink({ type: 'uri', value: 'https://a/' })).toBe(true)
    for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x']) expect(q.isLink({ type: 'uri', value })).toBe(false)
    expect(q.isLink({ type: 'literal', value: 'https://a/' })).toBe(false)
  })
  it('writes standard CSV', () => {
    const csv = q.toCsv({ kind: 'table', vars: ['a', 'b'], rows: [{ a: { type: 'uri', value: 'http://x/' }, b: { type: 'literal', value: 'say "hi",\nyou' } }, { a: { type: 'bnode', value: 'b0' }, b: undefined }] })
    expect(csv).toBe('a,b\r\nhttp://x/,"say ""hi"",\nyou"\r\n_:b0,\r\n')
  })
  it('pages rows', () => {
    const rows = Array.from({ length: 250 }, (_, i) => i)
    expect(q.pageOf(rows, 2)).toMatchObject({ page: 2, pages: 3, from: 201, to: 250 })
    expect(q.pageOf(rows, 99).page).toBe(2)
    expect(q.pageOf([], 0)).toMatchObject({ pages: 1, from: 0, to: 0 })
  })
  it('makes error pages readable', () => {
    expect(q.errorText('<html><style>x{}</style><h1>Bad</h1><p>line &lt;1&gt;</p></html>')).toBe('Bad line <1>')
    expect(q.errorText('SPARQL-QUERY: queryStr=x\njava.util.concurrent.ExecutionException: Lexical error\n\tat java.x.y(FutureTask.java:122)\n\tat b')).toMatch(/Lexical error$/)
  })
})

describe('documents', () => {
  it('queries Turtle and JSON-LD with the session', async () => {
    const d = deps()
    const o = await go('https://pod.example/a.ttl', 'SELECT ?name { :me foaf:name ?name }', d)
    expect(names(o)).toEqual(['Ada'])
    expect((o.results as any).rows[0].name.lang).toBe('en')
    expect(d.session).toHaveBeenCalled()
    expect(d.plain).not.toHaveBeenCalled()
    expect(names(await go('https://pod.example/b.jsonld', 'SELECT ?name { ?s foaf:name ?name }'))).toEqual(['Bob'])
  })
  it('handles ASK, CONSTRUCT and all triples', async () => {
    expect((await go('https://pod.example/a.ttl', 'ASK { :me foaf:name ?x }')).results).toEqual({ kind: 'boolean', value: true })
    expect((await go('https://pod.example/a.ttl', 'CONSTRUCT { ?s foaf:nick ?n } WHERE { ?s foaf:name ?n }')).results).toMatchObject({ vars: ['subject', 'predicate', 'object'], rows: [{ predicate: { value: 'http://xmlns.com/foaf/0.1/nick' } }] })
    expect(((await go('https://pod.example/a.ttl', q.ALL_TRIPLES)).results as any).rows).toHaveLength(2)
  })
  it('queries a folder listing, or its files too, leaving out what is broken', async () => {
    expect(((await go('https://pod.example/dir/', 'SELECT ?m { <> ldp:contains ?m }')).results as any).rows).toHaveLength(5)
    const d = deps()
    const o = await go('https://pod.example/dir/', 'SELECT ?name { ?s foaf:name ?name }', d, { includeFiles: true })
    expect(names(o)).toEqual(['One', 'Two'])
    expect(o.warnings.join()).toContain('broken.ttl was left out')
    expect(vi.mocked(d.session).mock.calls.map((c) => c[0])).not.toContain('https://pod.example/dir/pic.jpg')
  })
  it('explains problems', async () => {
    await expect(go('https://pod.example/private.ttl', q.ALL_TRIPLES)).rejects.toThrow(/is private. Log in/)
    await expect(go('https://pod.example/none.ttl', q.ALL_TRIPLES)).rejects.toThrow(/404/)
    await expect(go('https://pod.example/bad.ttl', q.ALL_TRIPLES)).rejects.toThrow(/could not be read as text\/turtle/)
    await expect(go('https://pod.example/a.ttl', 'SELECT WHERE')).rejects.toThrow(/could not be run/)
    await expect(go('https://pod.example/a.ttl', 'DELETE WHERE {?s ?p ?o}')).rejects.toThrow(/only reads/)
    await expect(go('https://pod.example/x', q.ALL_TRIPLES, deps(), { kind: 'document' })).rejects.toThrow(/not RDF/)
  })
})

describe('endpoints', () => {
  const json = (vars: string[], rows: any[]) => new Response(JSON.stringify({ head: { vars }, results: { bindings: rows } }), { headers: { 'content-type': 'application/sparql-results+json' } })
  it('asks without the login and without a preflight', async () => {
    const plain = vi.fn(async (_u: string, _i?: RequestInit) => json(['x'], [{ x: { type: 'uri', value: 'http://a/' } }]))
    const d = deps({ plain })
    const o = await go('https://query.wikidata.org/sparql', 'SELECT ?x { ?x wdt:P31 wd:Q5 } LIMIT 1', d)
    expect(names(o, 'x')).toEqual(['http://a/'])
    const [u, init] = plain.mock.calls[0]
    expect(new URL(u).searchParams.get('query')).toContain('PREFIX wdt:')
    expect(init).toMatchObject({ credentials: 'omit' })
    expect(Object.keys(init!.headers as object)).toEqual(['Accept'])
    expect(d.session).not.toHaveBeenCalled()
  })
  it('falls back to the app for servers without CORS, and says so when nothing works', async () => {
    const plain = vi.fn(async () => { throw new TypeError('Load failed') })
    const proxy = vi.fn(async () => json(['x'], []))
    expect(((await go('https://e.example/sparql', q.ALL_TRIPLES, deps({ plain, proxy }))).results as any).rows).toEqual([])
    await expect(go('https://e.example/sparql', q.ALL_TRIPLES, deps({ plain }))).rejects.toThrow(/could not be reached/)
  })
  it('uses the login only for the user\'s own server', async () => {
    const session = vi.fn(async () => json(['x'], []))
    const d = deps({ session, mayUseLogin: (u) => u.startsWith('https://mine.example/') })
    await go('https://mine.example/sparql', q.ALL_TRIPLES, d)
    expect(session).toHaveBeenCalledOnce()
    expect(d.plain).not.toHaveBeenCalled()
  })
  it('posts long queries and reports errors', async () => {
    const plain = vi.fn(async (_u: string, i?: RequestInit) => i?.method === 'POST' ? new Response('<h1>Timeout</h1>', { status: 500 }) : new Response('<html>', { headers: { 'content-type': 'text/html' } }))
    await expect(go('https://e.example/sparql', q.ALL_TRIPLES + ' #' + 'x'.repeat(5000), deps({ plain }))).rejects.toThrow('status 500: Timeout')
    await expect(go('https://e.example/sparql', q.ALL_TRIPLES, deps({ plain }))).rejects.toThrow(/web page, not/)
  })
  it('can be cancelled', async () => {
    const ac = new AbortController()
    const p = runQuery({ source: 'https://e.example/sparql', query: q.ALL_TRIPLES, kind: 'auto', includeFiles: false }, deps({ plain: (_u, i) => new Promise((_r, rej) => i!.signal!.addEventListener('abort', () => rej(new Error('aborted')))) }), ac.signal)
    setTimeout(() => ac.abort(), 5)
    await expect(p).rejects.toThrow('aborted')
  })
})
