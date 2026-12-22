// scripts/check-catalog.mjs — does every external address of the shipped plugin catalog respond?
// One plain GET per address (retried once after a failure): no login, no cookies, no personal data.
// Writes src/features/plugins/link-status.json, which the catalog uses to mark dead entries.
//   node scripts/check-catalog.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as mod from 'rdflib'

const $rdf = mod.default?.graph ? mod.default : mod
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = resolve(root, 'src/features/plugins/upstream')
const base = 'https://data-kitchen.invalid/dk-pod/dk/'
const UI = $rdf.Namespace('http://www.w3.org/ns/ui#')
const SCHEMA = $rdf.Namespace('http://schema.org/')

const urls = new Map() // url -> labels
const collect = (file, uri) => {
  const kb = $rdf.graph()
  $rdf.parse(readFileSync(resolve(dir, file), 'utf8'), kb, uri, 'text/turtle')
  for (const st of kb.statementsMatching(undefined, SCHEMA('additionalType'), UI('Link'))) {
    const url = kb.any(st.subject, SCHEMA('url'))?.value
    const label = kb.any(st.subject, UI('label'))?.value ?? st.subject.value
    if (url) urls.set(url, [...new Set([...(urls.get(url) ?? []), label])])
  }
}
collect('ui-data/data-kitchen-plugins-catalog.ttl', base + 'ui-data/data-kitchen-plugins-catalog.ttl')
for (const f of readdirSync(resolve(dir, 'plugins'))) if (f.endsWith('.ttl')) collect('plugins/' + f, base + 'plugins/' + f)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function get(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(25000), headers: { Accept: 'text/html,*/*;q=0.5', 'User-Agent': 'Mozilla/5.0 (compatible; link-check)' } })
    const body = (await res.text()).slice(0, 200000)
    return { status: res.status, finalUrl: res.url, title: /<title[^>]*>([^<]*)/i.exec(body)?.[1]?.trim().slice(0, 120) ?? '', bytes: body.length }
  } catch (e) {
    return { status: 0, error: String(e?.cause?.code ?? e?.cause?.message ?? e?.name ?? e) }
  }
}
/** ok: a page came back. restricted: the server answered but refuses scripts (401, 403, 405, 429). dead: everything else. */
const verdict = (r) => (r.status >= 200 && r.status < 400 ? 'ok' : [401, 403, 405, 429].includes(r.status) ? 'restricted' : 'dead')

const queue = [...urls.keys()].sort()
const out = {}
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let url; (url = queue.shift());) {
    let r = await get(url)
    if (verdict(r) === 'dead') { await sleep(4000); r = await get(url) }
    out[url] = { state: verdict(r), status: r.status, ...(r.error ? { error: r.error } : {}), ...(r.finalUrl && r.finalUrl !== url ? { finalUrl: r.finalUrl } : {}) }
    console.log(out[url].state.padEnd(10), String(r.status).padEnd(4), urls.get(url).join(', ').padEnd(28), url, r.error ?? '', r.title ? `“${r.title}”` : '', r.bytes ?? '')
  }
}))
const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]))
writeFileSync(resolve(root, 'src/features/plugins/link-status.json'), JSON.stringify({ checked: new Date().toISOString().slice(0, 10), links: sorted }, null, 1) + '\n')
const n = (s) => Object.values(out).filter((x) => x.state === s).length
console.log(`\n${Object.keys(out).length} addresses: ${n('ok')} ok, ${n('restricted')} restricted, ${n('dead')} dead`)
