/** Settings → "Settings as RDF": export, import with a preview, and the copy kept in config.ttl. */
import { useState } from 'preact/hooks'
import { FileCog, FileDown, FileUp } from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { clampZoom } from '../../core/config'
import { mash } from '../../solid'
import { store } from '../../store'
import { Button, Code, Dialog, ErrorText, Muted, Section } from '../../ui/kit'
import { editors } from '../editors/edits'
import type { StatementLike } from '../graph/model'
import { defineFeature } from '../types'
import { fromTurtle, toTurtle, type Geometry, type Import } from './model'

const BASE = 'https://data-kitchen.invalid/settings.ttl'

async function current(): Promise<string> {
  const window = inTauri ? await backend.invoke<Geometry>('window_geometry').catch(() => null) : null
  return toTurtle(store.config, { window, editors: editors() })
}

export function readSettings(text: string): Import {
  if (text.length > 1024 * 1024) throw new Error('The file is larger than 1 MB, so it is not a settings file.')
  const g = mash.$rdf.graph()
  try { mash.$rdf.parse(text, g, BASE, 'text/turtle') } catch (e) { throw new Error('The file is not valid Turtle. ' + String((e as Error).message ?? e).slice(0, 300)) }
  return fromTurtle(g.statements as StatementLike[], BASE, store.config)
}

export async function applySettings(i: Import): Promise<void> {
  store.setConfig((c) => ({ ...c, ...i.patch, textZoom: clampZoom(i.patch.textZoom ?? c.textZoom) }))
  if (i.patch.appearance) await backend.setAppearance(i.patch.appearance)
  if (i.window && inTauri) await backend.invoke('window_geometry_set', { ...i.window }).catch((e) => store.toast('error', String(e)))
}

function RdfSettings() {
  const [found, setFound] = useState<Import | null>(null)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    try {
      const path = await backend.invoke<string | null>('save_text', { name: 'data-kitchen-settings.ttl', text: await current() })
      if (path) store.toast('success', `Saved ${path}`)
    } catch (e) { store.toast('error', String(e)) }
  }
  const pick = async (e: Event) => {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    setError(null)
    try { setFound(readSettings(await f.text())) } catch (err) { setError((err as Error).message) }
  }
  const apply = async () => { const i = found!; setFound(null); await applySettings(i); store.toast('success', 'Settings imported') }
  const size = found?.window ? `${found.window.width} × ${found.window.height}${found.window.x === undefined ? ', centred' : ''}` : null
  return (
    <Section title="Settings as RDF" icon={<FileCog size={16} />} id="settings-rdf">
      <Muted>Your settings are also kept as Turtle in <Code>config.ttl</Code>, in the vocabulary of the original Data Kitchen. The file has no passwords or logins. Importing shows you every change first.</Muted>
      <div class="mt-2.5 flex flex-wrap gap-2">
        <Button id="dk-settings-export" disabled={!inTauri} onClick={save}><FileDown size={14} />Export…</Button>
        <label class="contents">
          <input id="dk-settings-import" type="file" accept=".ttl,text/turtle" class="sr-only" onChange={pick} />
          <Button onClick={() => document.getElementById('dk-settings-import')?.click()}><FileUp size={14} />Import…</Button>
        </label>
      </div>
      {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      {found && (
        <Dialog id="dk-settings-preview" class="w-160" title="Import settings" icon={<FileCog size={18} />} onClose={() => setFound(null)}>
          <div class="max-h-[55vh] overflow-auto">
            {found.changes.length || size ? (
              <table class="w-full border-collapse text-base">
                <thead><tr class="text-left text-sm text-muted"><th class="py-1 pr-3 font-medium">Setting</th><th class="py-1 pr-3 font-medium">Now</th><th class="py-1 font-medium">After the import</th></tr></thead>
                <tbody>
                  {found.changes.map((c) => <tr key={c.label} class="border-t border-border align-top"><td class="py-1.5 pr-3 font-medium whitespace-nowrap">{c.label}</td><td class="py-1.5 pr-3 [overflow-wrap:anywhere] text-muted">{c.from}</td><td class="py-1.5 [overflow-wrap:anywhere]">{c.to}</td></tr>)}
                  {size && <tr class="border-t border-border"><td class="py-1.5 pr-3 font-medium">Window</td><td /><td class="py-1.5">{size}</td></tr>}
                </tbody>
              </table>
            ) : <Muted>The file changes nothing.</Muted>}
            {found.problems.length > 0 && <><h3 class="mt-4 mb-1 text-base font-semibold">Left out</h3><ul class="list-disc pl-5 text-base text-muted">{found.problems.map((p) => <li key={p}>{p}</li>)}</ul></>}
          </div>
          <div class="mt-4 flex gap-2">
            <Button id="dk-settings-apply" variant="primary" disabled={!found.changes.length && !found.window} onClick={apply}>Import</Button>
            <Button onClick={() => setFound(null)}>Cancel</Button>
          </div>
        </Dialog>
      )}
    </Section>
  )
}

export default defineFeature({
  id: 'settings-rdf',
  title: 'Settings as RDF',
  icon: FileCog,
  builtin: true,
  settings: RdfSettings,
  order: 90,
  init: () => {
    if (!inTauri) return
    let last: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let config: unknown = null
    const write = async () => {
      const text = await current()
      if (text === last) return
      last = text
      await backend.invoke('settings_ttl_write', { text }).catch((e) => console.warn('[data-kitchen] config.ttl', e))
    }
    const plan = () => { if (store.config === config) return; config = store.config; clearTimeout(timer); timer = setTimeout(write, 1000) }
    store.subscribe(plan)
    plan()
  },
})
