import { updateDoc, useDoc } from '../media/doc'
import type { SearchEngine } from '../media/model'
import { parseTurtle } from '../media/rdf'
import { parseEngines } from './engines'
import ttl from './data/search-engines.ttl?raw'

let original: SearchEngine[] | null = null
export function useEngines() {
  const doc = useDoc()
  return {
    engines: doc ? doc.engines ?? (original ??= parseEngines(parseTurtle, ttl)) : null,
    edited: !!doc?.engines, save: (engines: SearchEngine[] | null) => updateDoc(() => ({ engines })),
  }
}
