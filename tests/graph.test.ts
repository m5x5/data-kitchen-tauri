import { beforeAll, describe, expect, it, vi } from 'vitest'
// @ts-expect-error no type declarations installed
import { JSDOM } from 'jsdom'
import { Store } from 'oxigraph'
import { buildGraph, detectFormat, type StatementLike } from '../src/features/graph/model'
import { graphUri, parseGraphUri } from '../src/features/graph/open'

type Safe = typeof import('../src/features/graph/safe')
type Render = typeof import('../src/features/graph/render')
let safe: Safe
let render: Render
beforeAll(async () => {
  const { window } = new JSDOM('<!doctype html><body>', { url: 'http://localhost/' })
  for (const k of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'NodeFilter', 'NamedNodeMap', 'DOMParser', 'HTMLTemplateElement', 'HTMLFormElement']) vi.stubGlobal(k, k === 'window' ? window : window[k])
  safe = await import('../src/features/graph/safe')
  render = await import('../src/features/graph/render')
})
const triples = (ttl: string): StatementLike[] => {
  const s = new Store()
  s.load(ttl, { format: 'text/turtle', base_iri: 'https://p/d.ttl' })
  return s.match(null, null, null, null).map((q) => ({ subject: q.subject, predicate: q.predicate, object: q.object })) as StatementLike[]
}

describe('formats', () => {
  it('uses the media type, and the extension for untyped files', () => {
    expect(detectFormat('text/turtle; charset=utf-8', 'https://a/x')).toBe('turtle')
    expect(detectFormat('text/plain', 'https://a/x.mmd?v=1')).toBe('mermaid')
    expect(detectFormat('application/octet-stream', 'https://a/x.MD')).toBe('markdown')
    expect(detectFormat('text/html', 'https://a/x.md')).toBeNull()
    expect(detectFormat('text/plain', 'https://a/x.txt')).toBeNull()
  })
  it('round-trips the address', () => { expect(parseGraphUri(graphUri('https://a/?x=1&y#z'))).toBe('https://a/?x=1&y#z') })
})

describe('RDF graph', () => {
  it('draws resources, and puts literals and types on them', () => {
    const g = buildGraph(triples('@prefix foaf: <http://xmlns.com/foaf/0.1/>. <#a> a foaf:Person; foaf:name "Ada"; foaf:knows <#b>, [ foaf:name "X" ].'), 'https://p/d.ttl')
    expect(g.nodes).toHaveLength(3)
    expect(g.nodes.find((n) => n.label === ':a')).toMatchObject({ title: 'Ada', type: 'foaf:Person', degree: 2 })
    expect(g.nodes.find((n) => n.blank)!.link).toBeNull()
    expect(g.links.map((l) => l.label)).toEqual(['foaf:knows', 'foaf:knows'])
  })
  it('keeps the best connected resources of a large graph', () => {
    const g = buildGraph(triples(Array.from({ length: 400 }, (_, i) => `<#hub> <#p> <#n${i}>.`).join('\n')), '', 50)
    expect(g.nodes).toHaveLength(50)
    expect(g.total).toBe(401)
    expect(g.nodes[0].id).toContain('#hub')
    expect(g.links).toHaveLength(49)
  })
})

describe('untrusted output', () => {
  const HOSTILE = `<script>parent.x=1</script><img src=x onerror="x()"><a href="javascript:x()">j</a><a href=" java\tscript:x()">k</a><a href="kitchen:settings">s</a>
<iframe src="https://evil/"></iframe><object data="x"></object><form action="https://evil/"><input name=q><button>b</button></form><style>*{display:none}</style><p style="position:fixed" onclick="x()">t</p>
<svg><script>x()</script></svg><math><mi xlink:href="javascript:x()">m</mi></math><base href="https://evil/"><meta http-equiv=refresh content="0;url=https://evil/"><a href="data:text/html,x">d</a><img srcset="https://evil/a 1x">`
  it('removes everything active from HTML in Markdown', async () => {
    const b = await render.markdownBody('# Hi\n\n' + HOSTILE, 'https://p/dir/a.md', false)
    expect(b.querySelectorAll('script,iframe,object,form,input,button,style,svg,math,base,meta')).toHaveLength(0)
    for (const el of b.querySelectorAll('*')) for (const a of el.attributes) {
      expect(a.name).not.toMatch(/^on|^style$|srcset/)
      expect(a.value).not.toMatch(/script:|kitchen:|data:text/i)
    }
    expect(b.querySelector('h1')!.textContent).toBe('Hi')
  })
  it('resolves links and images against the document', async () => {
    const b = await render.markdownBody('[x](../b.md) ![i](pic.png) [m](mailto:a@b.c) [h](#top)', 'https://p/dir/a.md', false)
    expect([...b.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://p/b.md', 'mailto:a@b.c', '#top'])
    expect(b.querySelector('img')!.getAttribute('src')).toBe('https://p/dir/pic.png')
  })
  it('draws Mermaid, also inside Markdown, and keeps the source of a broken diagram', async () => {
    const b = await render.markdownBody('```mermaid\nflowchart LR\n A[Hello] --> B\n```\n\n```mermaid\nflowchart LR\n A -->\n```', '', true)
    expect(b.querySelectorAll('svg')).toHaveLength(1)
    expect(b.querySelector('svg')!.textContent).toContain('Hello')
    expect(b.querySelector('code')!.textContent).toContain('A -->')
  })
  it('does not let a diagram change the security level, load anything or run code', async () => {
    for (const src of [
      '%%{init: {"securityLevel":"loose","themeCSS":"@import url(https://evil.example/x.css);"}}%%\nflowchart LR\n A["<img src=x onerror=alert(1)><script>1</script>x"] --> B\n click B "javascript:alert(1)"\n click A call evil()',
      '---\nconfig:\n  securityLevel: loose\n  fontFamily: "a;}@import url(https://evil.example/)"\n---\nflowchart LR\n A@{img: "https://evil.example/p.png", label: "q"} --> B',
    ]) {
      const html = (await render.mermaidSvg(src, false)).outerHTML
      expect(html).not.toMatch(/evil|javascript:|<script|<image|foreignObject|\son\w+=/i)
    }
    await expect(render.mermaidSvg('flowchart LR\n A -->', false)).rejects.toThrow(/line 2/)
  })
  it('cleans raw SVG and its CSS', () => {
    const s = safe.sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><style>@import "https://evil/a.css"; .a{fill:u\\72l(https://evil/b);marker:url(#m)}</style><image href="https://evil/c"/><use href="https://evil/d#e"/><a href="javascript:x()"><text>t</text></a><foreignObject><p>h</p></foreignObject><rect style="fill:url(https://evil/f)"/></svg>')!
    expect(s.outerHTML).not.toMatch(/evil|onload|javascript|foreignObject/i)
    expect(s.outerHTML).toContain('url(#m)')
    expect(safe.safeCss('a{b:url(https://evil/x')).not.toMatch(/evil/)
    expect(safe.safeCss('@im/**/port "https://evil/";@\\69mport "https://evil/";')).not.toMatch(/evil/)
  })
})
