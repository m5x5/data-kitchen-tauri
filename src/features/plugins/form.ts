/**
 * Forms from SHACL: a node shape becomes a list of fields, a resource becomes an editable draft, and
 * a draft is written back by changing only the values of the shape's properties.
 */
import { docOf, fragOf, keyOf, lit, mint, NS, rdf, sym, value, type Graph, type Node } from './rdf'

export type FieldKind = 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'datetime' | 'iri' | 'choice' | 'record'

export interface Choice { value: string; label: string; iri: boolean }
export interface Field {
  path: string
  name: string
  hint: string | null
  kind: FieldKind
  min: number
  max: number
  datatype: string | null
  /** The value may be an address or text (e.g. an icon: image or emoji). */
  either: boolean
  choices: Choice[]
  /** For records: the fields of the nested shape, its class, and the property that orders them. */
  fields: Field[]
  itemClass: string | null
  sortBy: string | null
}

export type Value = { iri: string } | { text: string } | { record: Draft }
export interface Draft {
  /** Node key (IRI or _:id); empty for a record that does not exist yet. */
  id: string
  /** Property → values; every field of the shape is present. */
  values: Record<string, Value[]>
}

const SH = NS.sh
const list = (n: Node | null | undefined): Node[] => n?.elements ?? []

/** Shapes that apply to a node: by target, or through the property that leads to it (foaf:primaryTopic). */
export function shapeFor(shapes: Graph, data: Graph, subject: string): string | null {
  const s = sym(subject)
  const nodeShapes = shapes.each(undefined, sym(NS.rdf + 'type'), sym(SH + 'NodeShape'))
  for (const shape of nodeShapes) {
    if (shapes.each(shape, sym(SH + 'targetNode')).some((n: Node) => n.value === subject)) return shape.value
    if (shapes.each(shape, sym(SH + 'targetClass')).some((c: Node) => data.holds(s, sym(NS.rdf + 'type'), c))) return shape.value
    if (shapes.each(shape, sym(SH + 'targetSubjectsOf')).some((p: Node) => data.any(s, p))) return shape.value
  }
  for (const shape of nodeShapes) {
    for (const p of shapes.each(shape, sym(SH + 'property'))) {
      const path = shapes.any(p, sym(SH + 'path'))
      const inner = shapes.any(p, sym(SH + 'node'))
      if (inner && path?.termType === 'NamedNode' && data.any(undefined, path, s)) return inner.value
    }
  }
  return null
}

const DATATYPES: Record<string, FieldKind> = {
  integer: 'integer', int: 'integer', nonNegativeInteger: 'integer', positiveInteger: 'integer', decimal: 'decimal', double: 'decimal', float: 'decimal',
  boolean: 'boolean', date: 'date', dateTime: 'datetime',
}

function labelOf(graphs: Graph[], n: Node): string {
  for (const g of graphs) {
    for (const p of [NS.rdfs + 'label', NS.skos + 'prefLabel', NS.dct + 'title', NS.schema + 'name']) {
      const v = value(g, n, p)
      if (v) return v
    }
  }
  return fragOf(n.value) || n.value
}

/**
 * The fields of a shape. sh:node mixins are merged in; in an sh:xone the branch is taken whose
 * sh:hasValue matches `current` (property → value), which is how a plugin's kind picks its address rule.
 */
export function fieldsOf(shapes: Graph, shape: string, vocab: Graph[] = [], current: (path: string) => string | null = () => null): Field[] {
  const out = new Map<string, Field>()
  const visit = (node: Node, depth: number, into: Map<string, Field>) => {
    if (depth > 6) return
    for (const p of shapes.each(node, sym(SH + 'property'))) {
      const path = shapes.any(p, sym(SH + 'path'))
      if (path?.termType !== 'NamedNode' || into.has(path.value)) continue
      const f = field(p, path.value, depth)
      if (f) into.set(path.value, f)
    }
    for (const n of shapes.each(node, sym(SH + 'node'))) visit(n, depth + 1, into)
    for (const branch of shapes.each(node, sym(SH + 'xone')).flatMap(list)) {
      const picks = shapes.each(branch, sym(SH + 'property')).every((p: Node) => {
        const want = shapes.any(p, sym(SH + 'hasValue'))
        const path = shapes.any(p, sym(SH + 'path'))
        return !want || current(path?.value ?? '') === want.value
      })
      if (picks) for (const n of shapes.each(branch, sym(SH + 'node'))) visit(n, depth + 1, into)
    }
  }
  const num = (p: Node, name: string, d: number): number => {
    const v = value(shapes, p, SH + name)
    return v === null || Number.isNaN(Number(v)) ? d : Number(v)
  }
  const field = (p: Node, path: string, depth: number): Field | null => {
    const get = (name: string): string | null => value(shapes, p, SH + name)
    const alternatives = shapes.each(p, sym(SH + 'or')).flatMap(list)
    // Only a fixed value (sh:hasValue and nothing else): not something to edit.
    if (get('hasValue') && !get('name') && !get('datatype') && !shapes.any(p, sym(SH + 'in'))) return null
    const datatype = get('datatype')
    const inList = [...list(shapes.any(p, sym(SH + 'in'))), ...alternatives.flatMap((alt: Node) => list(shapes.any(alt, sym(SH + 'in'))))]
    const cls = shapes.any(p, sym(SH + 'class'))
    const inner = shapes.any(p, sym(SH + 'node'))
    let kind: FieldKind = datatype ? DATATYPES[datatype.split('#')[1]] ?? 'text' : 'text'
    let choices: Choice[] = []
    const fields = new Map<string, Field>()
    if (inner) {
      kind = 'record'
      visit(inner, depth + 1, fields)
    } else if (inList.length) {
      kind = 'choice'
      choices = inList.map((n) => ({ value: n.value, label: n.termType === 'NamedNode' ? labelOf([shapes, ...vocab], n) : n.value, iri: n.termType === 'NamedNode' }))
    } else if (cls) {
      kind = 'choice'
      const seen = new Set<string>()
      for (const g of [shapes, ...vocab]) {
        for (const n of g.each(undefined, sym(NS.rdf + 'type'), cls)) {
          if (n.termType === 'NamedNode' && !seen.has(n.value)) { seen.add(n.value); choices.push({ value: n.value, label: labelOf([shapes, ...vocab], n), iri: true }) }
        }
      }
    } else if (get('nodeKind') === SH + 'IRI' || datatype === NS.xsd + 'anyURI') kind = 'iri'
    return {
      path,
      name: get('name') ?? (fragOf(path) || path.split('/').pop()!),
      hint: get('description'),
      kind,
      min: num(p, 'minCount', 0),
      max: num(p, 'maxCount', Infinity),
      datatype: datatype ?? null,
      either: !datatype && alternatives.length > 0 && !inList.length && kind === 'text',
      choices,
      fields: [...fields.values()],
      itemClass: cls && inner ? cls.value : null,
      sortBy: value(shapes, p, NS.ui + 'sortBy'),
    }
  }
  visit(sym(shape), 0, out)
  return [...out.values()]
}

const nodeOf = (id: string): Node => (id.startsWith('_:') ? rdf().blankNode(id.slice(2)) : sym(id))

export function readDraft(data: Graph, id: string, fields: Field[]): Draft {
  const s = nodeOf(id)
  const out: Draft = { id, values: {} }
  for (const f of fields) {
    const objects = [...data.each(s, sym(f.path))]
    if (f.kind === 'record' && f.sortBy) {
      const pos = (n: Node) => Number(value(data, n, f.sortBy!) ?? Infinity)
      objects.sort((x, y) => (pos(x) === pos(y) ? 0 : pos(x) - pos(y)))
    }
    out.values[f.path] = objects.map((o: Node): Value => (f.kind === 'record' ? { record: readDraft(data, keyOf(o), f.fields) } : o.termType === 'NamedNode' ? { iri: o.value } : { text: o.value }))
  }
  return out
}

export function emptyRecord(fields: Field[]): Draft {
  return { id: '', values: Object.fromEntries(fields.map((f) => [f.path, f.min > 0 && f.kind !== 'record' ? [{ text: '' }] : []])) }
}

const same = (x: Node, y: Node): boolean => x.termType === y.termType && x.value === y.value && (x.datatype?.value ?? '') === (y.datatype?.value ?? '')
const isAddress = (v: string): boolean => /^[a-z][a-z0-9+.-]*:[^\s]+$/i.test(v)

/** The RDF term for what was typed. Text that is no address stays text, so validation can say so. */
function termFor(f: Field, v: Value): Node | null {
  const text = 'iri' in v ? v.iri : 'text' in v ? v.text.trim() : ''
  if (!text) return null
  if (f.kind === 'choice') {
    const c = f.choices.find((x) => x.value === text)
    return c ? (c.iri ? sym(text) : lit(text)) : 'iri' in v ? sym(text) : lit(text)
  }
  if (f.kind === 'iri') return isAddress(text) ? sym(text) : lit(text)
  if (f.either) return 'iri' in v && isAddress(text) ? sym(text) : lit(text)
  return lit(text, f.datatype && f.datatype !== NS.xsd + 'string' ? f.datatype : undefined)
}

/**
 * Write a draft into a graph. Only the shape's own properties change, and only where the value
 * differs; other triples of the resource and of its records stay. Returns the draft's node.
 */
export function writeDraft(data: Graph, draft: Draft, fields: Field[], doc: string, hint = 'item'): Node {
  const why = sym(doc)
  const s = draft.id ? nodeOf(draft.id) : sym(mint(data, docOf(doc), hint))
  if (!draft.id) draft.id = keyOf(s)
  for (const f of fields) {
    const p = sym(f.path)
    const before: Node[] = data.each(s, p)
    let after: Node[]
    if (f.kind === 'record') {
      after = (draft.values[f.path] ?? []).filter((v): v is { record: Draft } => 'record' in v).map(({ record }, i) => {
        if (f.sortBy) record.values[f.sortBy] = [{ text: String(i + 1) }]
        const isNew = !record.id
        const named = Object.values(record.values).flat().find((v) => 'text' in v && v.text && !/^\d+$/.test(v.text)) as { text: string } | undefined
        // New parameters are blank nodes like the shipped ones; ordered records get an address.
        if (isNew && !f.sortBy) record.id = '_:' + rdf().blankNode().value
        const n = writeDraft(data, record, f.fields, doc, `${fragOf(draft.id) || 'item'}-${named?.text ?? 'item'}`)
        if (isNew && f.itemClass) data.add(n, sym(NS.rdf + 'type'), sym(f.itemClass), why)
        return n
      })
      for (const gone of before.filter((o) => !after.some((n) => same(o, n)))) {
        data.removeMatches(s, p, gone)
        if (!data.any(undefined, undefined, gone)) data.removeMatches(gone)
      }
    } else {
      after = (draft.values[f.path] ?? []).map((v) => termFor(f, v)).filter(Boolean)
      for (const gone of before.filter((o) => !after.some((n) => same(o, n)))) data.removeMatches(s, p, gone)
    }
    for (const n of after) if (!before.some((o) => same(o, n)) && !data.holds(s, p, n)) data.add(s, p, n, why)
  }
  return s
}
