/** Small read-only view on a Turtle document, parsed with the rdflib that mashlib brings along. */
export interface Triple { s: string; p: string; o: string }
export type ParseTurtle = (text: string, base: string) => Triple[]

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  dct: 'http://purl.org/dc/terms/',
  dcat: 'http://www.w3.org/ns/dcat#',
  foaf: 'http://xmlns.com/foaf/0.1/',
  schema: 'http://schema.org/',
  mo: 'http://purl.org/ontology/mo/',
  hydra: 'http://www.w3.org/ns/hydra/core#',
}

export const parseWith = ($rdf: any): ParseTurtle => (text, base) => {
  const g = $rdf.graph()
  $rdf.parse(text, g, base, 'text/turtle')
  return g.statements.map((t: any) => ({ s: t.subject.value, p: t.predicate.value, o: t.object.value }))
}

export const parseTurtle: ParseTurtle = (text, base) => parseWith((window as any).$rdf)(text, base)

export class Doc {
  private bySubject = new Map<string, Triple[]>()
  constructor(readonly triples: Triple[]) {
    for (const t of triples) {
      const l = this.bySubject.get(t.s)
      if (l) l.push(t)
      else this.bySubject.set(t.s, [t])
    }
  }
  all(s: string, p: string): string[] {
    return (this.bySubject.get(s) ?? []).filter((t) => t.p === p).map((t) => t.o)
  }
  one(s: string, p: string): string {
    return (this.bySubject.get(s) ?? []).find((t) => t.p === p)?.o ?? ''
  }
  has(s: string): boolean {
    return this.bySubject.has(s)
  }
  /** Subjects with one of these types, in document order. */
  ofType(...types: string[]): string[] {
    const out = new Set<string>()
    for (const t of this.triples) if (t.p === NS.rdf + 'type' && types.includes(t.o)) out.add(t.s)
    return [...out]
  }
  /** Subjects pointing at `o` with `p`, in document order. */
  subjects(p: string, o: string): string[] {
    return this.triples.filter((t) => t.p === p && t.o === o).map((t) => t.s)
  }
}
