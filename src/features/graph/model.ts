/** Live graph page: formats and the RDF graph model (pure). */
import { shorten } from '../query/engine'

export type Format = 'turtle' | 'jsonld' | 'rdfxml' | 'markdown' | 'mermaid'
export const FORMATS: { value: Format; label: string; mime: string; ext: string[]; types: string[] }[] = [
  { value: 'turtle', label: 'Turtle', mime: 'text/turtle', ext: ['ttl', 'n3', 'nt', 'acl', 'meta'], types: ['text/turtle', 'text/n3', 'application/n-triples', 'application/x-turtle'] },
  { value: 'jsonld', label: 'JSON-LD', mime: 'application/ld+json', ext: ['jsonld'], types: ['application/ld+json'] },
  { value: 'rdfxml', label: 'RDF/XML', mime: 'application/rdf+xml', ext: ['rdf', 'owl'], types: ['application/rdf+xml'] },
  { value: 'markdown', label: 'Markdown', mime: 'text/markdown', ext: ['md', 'markdown'], types: ['text/markdown', 'text/x-markdown'] },
  { value: 'mermaid', label: 'Mermaid', mime: 'text/x-mermaid', ext: ['mmd', 'mermaid'], types: ['text/x-mermaid', 'text/vnd.mermaid'] },
]
export const isRdf = (f: Format) => f === 'turtle' || f === 'jsonld' || f === 'rdfxml'

/** From the media type; the extension decides for untyped files (servers often do not know .mmd). */
export function detectFormat(contentType: string | null, uri: string): Format | null {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase()
  const byType = FORMATS.find((f) => f.types.includes(mime))
  if (byType) return byType.value
  const ext = /\.([a-z0-9]+)$/i.exec(uri.replace(/[?#].*$/, ''))?.[1]?.toLowerCase() ?? ''
  if (mime && !/^text\/plain$|octet-stream$|^application\/(json|xml)$|^text\/xml$/.test(mime)) return null
  return FORMATS.find((f) => f.ext.includes(ext))?.value ?? null
}

export interface TermLike { termType: string; value: string; language?: string }
export interface StatementLike { subject: TermLike; predicate: TermLike; object: TermLike }
export interface GNode { id: string; label: string; title: string | null; type: string | null; blank: boolean; link: string | null; props: { label: string; value: string }[]; degree: number }
export interface GLink { source: string; target: string; label: string }
export interface Graph { nodes: GNode[]; links: GLink[]; total: number; triples: number }

const NAMES = new Set([
  'http://www.w3.org/2000/01/rdf-schema#label', 'http://xmlns.com/foaf/0.1/name', 'http://www.w3.org/2004/02/skos/core#prefLabel', 'http://www.w3.org/2006/vcard/ns#fn',
  'http://purl.org/dc/elements/1.1/title', 'http://purl.org/dc/terms/title', 'https://schema.org/name', 'http://schema.org/name',
])
const TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
export const MAX_NODES = 250

/** Resources become nodes; literals and types are shown on them. Very large graphs keep the best connected nodes. */
export function buildGraph(sts: StatementLike[], source = '', max = MAX_NODES): Graph {
  const nodes = new Map<string, GNode>()
  const links: GLink[] = []
  const key = (t: TermLike) => (t.termType === 'BlankNode' ? '_:' : '') + t.value
  const node = (t: TermLike) => {
    const id = key(t)
    let n = nodes.get(id)
    if (!n) {
      const blank = t.termType === 'BlankNode'
      n = { id, label: blank ? '[ ]' : shorten(t.value, { source }), title: null, type: null, blank, link: !blank && /^https?:/.test(t.value) ? t.value : null, props: [], degree: 0 }
      nodes.set(id, n)
    }
    return n
  }
  for (const { subject: s, predicate: p, object: o } of sts) {
    const from = node(s)
    const label = shorten(p.value, { source })
    if (p.value === TYPE && o.termType === 'NamedNode') {
      from.type ??= shorten(o.value, { source })
      from.props.push({ label: 'a', value: shorten(o.value, { source }) })
    } else if (o.termType === 'NamedNode' || o.termType === 'BlankNode') {
      const to = node(o)
      from.degree++; to.degree++
      links.push({ source: from.id, target: to.id, label })
    } else if (o.termType === 'Collection') {
      from.props.push({ label, value: '( list )' })
      for (const x of (o as unknown as { elements?: TermLike[] }).elements ?? []) {
        if (x.termType === 'Literal') { from.props.push({ label: `${label} (item)`, value: x.value }); continue }
        const to = node(x)
        from.degree++; to.degree++
        links.push({ source: from.id, target: to.id, label })
      }
    } else {
      if (NAMES.has(p.value)) from.title ??= o.value
      from.props.push({ label, value: o.value })
    }
  }
  const total = nodes.size
  let list = [...nodes.values()]
  if (list.length > max) list = list.sort((a, b) => b.degree - a.degree).slice(0, max)
  const keep = new Set(list.map((n) => n.id))
  return { nodes: list, links: links.filter((l) => keep.has(l.source) && keep.has(l.target)), total, triples: sts.length }
}

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
