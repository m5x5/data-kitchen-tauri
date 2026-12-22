/** Runs queries on loaded documents off the main thread, so a slow query can be cancelled. */
import init, { Store } from 'oxigraph/web.js'
import wasmUrl from 'oxigraph/web_bg.wasm?url'

export interface LoadedDoc { uri: string; format: string; text: string }
export interface WorkerRequest { docs: LoadedDoc[]; query: string; base: string; form: 'SELECT' | 'ASK' | 'CONSTRUCT' | 'DESCRIBE' }
export type WorkerReply = { ok: true; json: string; triples: number } | { ok: false; error: string; doc?: string }

const TRIPLES_JSON = (store: Store, base: string) =>
  store.query('SELECT ?subject ?predicate ?object WHERE { ?subject ?predicate ?object }', { base_iri: base, results_format: 'application/sparql-results+json' }) as string

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { docs, query, base, form } = e.data
  const reply = (r: WorkerReply) => self.postMessage(r)
  try {
    await init({ module_or_path: wasmUrl })
    const store = new Store()
    for (const d of docs) {
      try {
        store.load(d.text, { format: d.format, base_iri: d.uri })
      } catch (err) {
        return reply({ ok: false, error: String((err as Error)?.message ?? err), doc: d.uri })
      }
    }
    const opts = { base_iri: base, use_default_graph_as_union: true }
    if (form === 'CONSTRUCT' || form === 'DESCRIBE') {
      const out = new Store(store.query(query, opts) as any)
      return reply({ ok: true, json: TRIPLES_JSON(out, base), triples: store.size })
    }
    reply({ ok: true, json: store.query(query, { ...opts, results_format: 'application/sparql-results+json' }) as string, triples: store.size })
  } catch (err) {
    reply({ ok: false, error: String((err as Error)?.message ?? err) })
  }
}
