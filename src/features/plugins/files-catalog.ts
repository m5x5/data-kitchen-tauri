/** The entries of the shipped catalog, to tell them from the ones the user added. */
import { CATALOG, shipped } from './files'
import { UiModel, type Entry } from './model'

let known: Map<string, Entry> | null = null
export function shippedEntries(): Map<string, Entry> {
  known ??= new Map(UiModel.from({ [CATALOG]: shipped(CATALOG)! }).catalog(CATALOG + '#Available').map((e) => [e.iri, e]))
  return known
}
