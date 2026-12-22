/**
 * rdflib access and names for the plugin system. In the app rdflib is the copy inside mashlib
 * (window.$rdf); unit tests pass their own with useRdf().
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Node = any
export type Graph = any

let lib: any = null
export function useRdf(x: any): void {
  lib = x
}
export function rdf(): any {
  const r = lib ?? (globalThis as any).$rdf
  if (!r) throw new Error('rdflib is not loaded')
  return r
}

/**
 * Data Kitchen's files name each other with paths on its own server (</dk-pod/dk/…>,
 * </node_modules/…>). They are read against this reserved address, which never resolves, so the
 * files load unchanged, stay relative when written back, and nothing can be fetched by accident.
 */
export const ROOT = 'https://data-kitchen.invalid/'
export const DK = ROOT + 'dk-pod/dk/'
export const SOL = ROOT + 'node_modules/sol-components/'

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  ui: 'http://www.w3.org/ns/ui#',
  schema: 'http://schema.org/',
  dct: 'http://purl.org/dc/terms/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  sh: 'http://www.w3.org/ns/shacl#',
  foaf: 'http://xmlns.com/foaf/0.1/',
} as const

export const sym = (iri: string): Node => rdf().sym(iri)
export const lit = (v: string, datatype?: string): Node => rdf().literal(v, datatype ? sym(datatype) : undefined)
export const a = (): Node => sym(NS.rdf + 'type')

export const docOf = (iri: string): string => iri.split('#')[0]
export const fragOf = (iri: string): string => (iri.includes('#') ? iri.slice(iri.indexOf('#') + 1) : '')

/** Stable text key of a node (blank nodes keep their identity inside one loaded graph). */
export const keyOf = (n: Node): string => (n.termType === 'BlankNode' ? '_:' + n.value : n.value)

export function value(g: Graph, s: Node, p: string): string | null {
  return g.any(s, sym(p))?.value ?? null
}
export function values(g: Graph, s: Node, p: string): string[] {
  return g.each(s, sym(p)).map((n: Node) => n.value)
}

export interface Prefixes { [prefix: string]: string }
export interface ParsedDoc { uri: string; statements: any[]; prefixes: Prefixes }

/** Parse one Turtle document. Throws with rdflib's message on bad input. */
export function parseTurtle(text: string, uri: string): ParsedDoc {
  const g = rdf().graph()
  rdf().parse(text, g, uri, 'text/turtle')
  return { uri, statements: g.statements.slice(), prefixes: { ...(g.namespaces ?? {}) } }
}

export function graphOf(statements: any[]): Graph {
  const g = rdf().graph()
  for (const st of statements) g.add(st.subject, st.predicate, st.object, st.why)
  return g
}

/** Write one document's statements as Turtle, with its own prefixes and relative addresses. */
export async function toTurtle(uri: string, statements: any[], prefixes: Prefixes): Promise<string> {
  const g = graphOf(statements)
  for (const [p, ns] of Object.entries(prefixes)) if (p) g.setPrefixForURI(p, ns)
  const out = await rdf().serialize(sym(uri), g, uri, 'text/turtle')
  if (typeof out !== 'string') throw new Error(`Could not write ${uri} as Turtle`)
  return out
}

/** A fragment for a new node, from its label ("About Solid" → "About-Solid"), unused in the graph. */
export function mint(g: Graph, doc: string, label: string): string {
  const base = label.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item'
  let frag = /^[A-Za-z]/.test(base) ? base : 'item-' + base
  for (let n = 2; g.any(sym(`${doc}#${frag}`)) || g.any(undefined, undefined, sym(`${doc}#${frag}`)); n++) frag = `${base}-${n}`
  return `${doc}#${frag}`
}

/** A second "#" and a few characters are not allowed in an IRI, though browsers open such addresses. */
export const strictIri = (iri: string): boolean => !/#.*#|[\s<>"{}|\\^`]/.test(iri)

/**
 * The document as strict servers accept it: an address that is no valid IRI (Data Kitchen's own
 * Matrix Chat entry has one) is written as text, which the shapes allow for schema:url and ui:icon.
 * One such address would make the pod refuse the whole file. Unchanged if there is none.
 */
export async function portable(uri: string, text: string): Promise<string> {
  const doc = parseTurtle(text, uri)
  let changed = false
  const g = rdf().graph()
  for (const st of doc.statements) {
    const loose = st.object.termType === 'NamedNode' && !strictIri(st.object.value) && [NS.schema + 'url', NS.ui + 'icon'].includes(st.predicate.value)
    changed ||= loose
    g.add(st.subject, st.predicate, loose ? lit(st.object.value) : st.object, st.why)
  }
  return changed ? toTurtle(uri, g.statements, doc.prefixes) : text
}
