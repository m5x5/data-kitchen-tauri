/**
 * SHACL validation of rdflib graphs (rdf-validate-shacl, loaded on first use). Imports in shapes
 * resolve only to files shipped with the app, never to the network.
 */
import SHACLValidator from 'rdf-validate-shacl'
import factory from 'rdf-validate-shacl/src/defaultEnv.js'
import { shipped } from './files'
import { fragOf, NS, parseTurtle, type Graph } from './rdf'

export interface Problem {
  /** The node the problem is about (blank nodes as _:id). */
  node: string
  /** The property (sh:path) or null for the node itself. */
  path: string | null
  value: string | null
  /** Local name of the constraint, e.g. MinCount. */
  constraint: string
  message: string
}

const f: any = factory

/** rdflib terms → RDF/JS quads; rdflib's Collection objects become rdf:first/rest lists. */
function toDataset(statements: any[]): any {
  const ds = f.dataset()
  const lists = new Map<any, any>()
  const term = (n: any): any => {
    switch (n.termType) {
      case 'NamedNode': return f.namedNode(n.value)
      case 'BlankNode': return f.blankNode(String(n.value))
      case 'Literal': return f.literal(n.value, n.language ? n.language : f.namedNode(n.datatype?.value ?? NS.xsd + 'string'))
      case 'Collection': {
        const known = lists.get(n)
        if (known) return known
        let rest = f.namedNode(NS.rdf + 'nil')
        for (const el of [...n.elements].reverse()) {
          const b = f.blankNode()
          ds.add(f.quad(b, f.namedNode(NS.rdf + 'first'), term(el)))
          ds.add(f.quad(b, f.namedNode(NS.rdf + 'rest'), rest))
          rest = b
        }
        lists.set(n, rest)
        return rest
      }
      default: throw new Error(`Cannot validate a ${n.termType}`)
    }
  }
  for (const st of statements) ds.add(f.quad(term(st.subject), term(st.predicate), term(st.object)))
  return ds
}

export interface Validator {
  /** Everything in `data` that a shape targets. */
  all(data: any[] | Graph): Promise<Problem[]>
  /** One node against one shape. */
  node(data: any[] | Graph, focus: string, shape: string): Promise<Problem[]>
}

const statements = (x: any): any[] => (Array.isArray(x) ? x : x.statements)

export function validator(shapes: Graph): Validator {
  const make = (): any => new SHACLValidator(toDataset(shapes.statements), {
    factory: f,
    allowNamedNodeInList: true,
    importGraph: async (url: any) => {
      const text = shipped(url.value)
      if (text === null) throw new Error(`The shape imports ${url.value}, which is not part of the app`)
      return toDataset(parseTurtle(text, url.value).statements)
    },
  } as any)
  return {
    async all(data) {
      return report(await make().validate(toDataset(statements(data))))
    },
    async node(data, focus, shape) {
      const term = focus.startsWith('_:') ? f.blankNode(focus.slice(2)) : f.namedNode(focus)
      return report(await make().validateNode(toDataset(statements(data)), term, f.namedNode(shape)))
    },
  }
}

function report(r: any): Problem[] {
  const out: Problem[] = []
  const walk = (results: any[]) => {
    for (const x of results) {
      const constraint = fragOf(x.sourceConstraintComponent?.value ?? '').replace(/ConstraintComponent$/, '')
      // "sh:node" and friends only say that a nested shape failed; the nested results say why.
      if (x.detail?.length) { walk(x.detail); continue }
      const v = x.value ? (x.value.termType === 'BlankNode' ? '_:' + x.value.value : x.value.value) : null
      out.push({
        node: x.focusNode?.termType === 'BlankNode' ? '_:' + x.focusNode.value : x.focusNode?.value ?? '',
        path: x.path?.termType === 'NamedNode' ? x.path.value : null,
        value: v,
        constraint,
        message: say(constraint, v, (x.message ?? []).map((m: any) => m.value).join(' ')),
      })
    }
  }
  walk(r.results)
  return out
}

/** Messages for people; the validator's own text for the rarer constraints. */
function say(constraint: string, v: string | null, fallback: string): string {
  const val = v === null || v.startsWith('_:') ? 'This value' : `“${v}”`
  switch (constraint) {
    case 'MinCount': return 'A value is needed.'
    case 'MaxCount': return 'Too many values.'
    case 'Datatype': return `${val} has the wrong type.`
    case 'NodeKind': return `${val} must be a web address.`
    case 'In': return `${val} is not one of the choices.`
    case 'Class': return `${val} is not one of the known choices.`
    case 'Pattern': return `${val} does not have the expected form.`
    case 'MinInclusive': case 'MinExclusive': return `${val} is too small.`
    case 'MaxInclusive': case 'MaxExclusive': return `${val} is too large.`
    default: return fallback || `Does not fit (${constraint}).`
  }
}
