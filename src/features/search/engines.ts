import type { SearchEngine } from '../media/model'
import { Doc, NS, type ParseTurtle } from '../media/rdf'

export function parseEngines(parse: ParseTurtle, ttl: string): SearchEngine[] {
  const d = new Doc(parse(ttl, 'https://data-kitchen.invalid/search-engines.ttl'))
  return d.ofType(NS.hydra + 'IriTemplate')
    .sort((a, b) => Number(d.one(a, NS.schema + 'position')) - Number(d.one(b, NS.schema + 'position')))
    .map((s) => ({ id: s.split('#').pop()!, label: d.one(s, NS.dct + 'title'), template: d.one(s, NS.hydra + 'template') }))
}

/** The address of a search. Inside a path a "/" in the query must not add a level. */
export const searchUrl = (e: SearchEngine, query: string) => e.template.split('{query}').join(encodeURIComponent(query.trim()))
