/** Dialogs of the Customize page: add a plugin, edit an entry, options. */
import { useEffect, useState } from 'preact/hooks'
import { CircleAlert, PackagePlus, Pencil, SlidersHorizontal, Trash2 } from 'lucide-preact'
import { store, useStore } from '../../store'
import { Button, Dialog, ErrorText, Field, Input, Muted, Segmented, Spinner, Switch, Textarea } from '../../ui/kit'
import { inspect, type Found } from './add'
import { UI_SHAPES, UI_VOCAB, shipped } from './files'
import { shippedEntries } from './files-catalog'
import { fieldsOf, readDraft, writeDraft, type Draft, type Field as ShapeField } from './form'
import type { Entry } from './model'
import { docOf, graphOf, NS, parseTurtle, sym, type Graph } from './rdf'
import { resolve } from './resolve'
import { hasFeature } from './run'
import { ShapeForm } from './ShapeForm'
import type { Problem } from './shacl'
import { AVAILABLE, plugins, uiValidator, usePlugins } from './state'

const PLUGIN = UI_SHAPES + '#PluginShape'
const KIND = NS.schema + 'additionalType'
const URL_ = NS.schema + 'url'
const TOPICS = NS.schema + 'keywords'
const MAIN = [NS.ui + 'label', URL_, NS.schema + 'description', NS.dct + 'publisher', TOPICS, NS.ui + 'icon']

let graphs: { shapes: Graph; vocab: Graph } | null = null
function shapeGraphs() {
  graphs ??= { shapes: graphOf(parseTurtle(shipped(UI_SHAPES)!, UI_SHAPES).statements), vocab: graphOf(parseTurtle(shipped(UI_VOCAB)!, UI_VOCAB).statements) }
  return graphs
}
export function pluginFields(kind: string | null): ShapeField[] {
  const { shapes, vocab } = shapeGraphs()
  const all = fieldsOf(shapes, PLUGIN, [vocab], (p) => (p === KIND ? kind : null))
  const rank = (f: ShapeField) => (MAIN.includes(f.path) ? MAIN.indexOf(f.path) : MAIN.length)
  return all.sort((x, y) => rank(x) - rank(y))
}

/** Problems of a draft before it is saved: the shape first, then what this app would refuse to open. */
export async function checkPlugin(graph: Graph, draft: Draft, fields: ShapeField[]): Promise<Problem[]> {
  const copy = graphOf(graph.statements.slice())
  writeDraft(copy, structuredClone(draft), fields, docOf(draft.id))
  const problems = await (await uiValidator()).node(copy, draft.id, PLUGIN)
  if (problems.length) return problems
  const m = Object.assign(Object.create(Object.getPrototypeOf(plugins.model!)), { graph: copy })
  const t = resolve(m.entry(draft.id), hasFeature)
  return t.do === 'none' && !t.missing ? [{ node: draft.id, path: URL_, value: null, constraint: 'Allowed', message: t.reason }] : []
}

function PluginForm({ fields, draft, problems, locked, onChange }: { fields: ShapeField[]; draft: Draft; problems: Problem[]; locked: string[]; onChange: (d: Draft) => void }) {
  const main = fields.filter((f) => MAIN.includes(f.path))
  const more = fields.filter((f) => !MAIN.includes(f.path) && f.path !== KIND)
  const hidden = problems.some((p) => !main.some((f) => f.path === p.path))
  return (
    <>
      <ShapeForm fields={main} draft={draft} problems={problems} onChange={onChange} locked={locked} />
      <details class="mt-4 rounded-lg border border-border px-3 py-2" open={hidden || undefined}>
        <summary class="cursor-default text-base font-medium">More</summary>
        <div class="mt-3"><ShapeForm fields={more} draft={draft} problems={problems} onChange={onChange} locked={locked} /></div>
      </details>
      {problems.filter((p) => !fields.some((f) => f.path === p.path)).map((p, i) => <div class="mt-2" key={i}><ErrorText>{p.message}</ErrorText></div>)}
    </>
  )
}

export function EditDialog({ iri, onClose }: { iri: string; onClose: () => void }) {
  const m = plugins.model!
  const [entry] = useState<Entry>(() => m.entry(iri))
  const [fields] = useState(() => pluginFields(m.graph.any(sym(iri), sym(KIND))?.value ?? null))
  const [draft, setDraft] = useState<Draft>(() => {
    const d = readDraft(m.graph, iri, fields)
    d.values[TOPICS] = entry.topics.map((text) => ({ text }))
    return d
  })
  const [problems, setProblems] = useState<Problem[]>([])
  const [busy, setBusy] = useState(false)
  const [remove, setRemove] = useState(false)
  const own = !shippedEntries().has(iri)
  // A component or command is one of the app's own parts: its address decides which one.
  const locked = entry.kind === 'link' ? [KIND] : [KIND, URL_]

  const save = async () => {
    setBusy(true)
    const found = await checkPlugin(m.graph, draft, fields)
    setProblems(found)
    if (found.length) return setBusy(false)
    const r = plugins.edit(`Edit “${entry.label}”`, (x) => {
      const d = structuredClone(draft)
      const topics = d.values[TOPICS].map((v) => ('text' in v ? v.text.trim() : '')).filter(Boolean)
      writeDraft(x.graph, d, fields.filter((f) => f.path !== TOPICS), docOf(iri))
      if (topics.join('\n') !== entry.topics.join('\n')) x.setTopics(iri, topics, docOf(AVAILABLE))
    })
    setBusy(false)
    if (r.ok) onClose()
    else setProblems([{ node: iri, path: null, value: null, constraint: '', message: r.error }])
  }
  return (
    <Dialog title={`Edit “${entry.label}”`} icon={<Pencil size={16} />} onClose={onClose} class="flex max-h-[80vh] flex-col">
      <div class="min-h-0 flex-1 overflow-auto px-1 pb-2">
        <p class="mb-3 text-sm text-muted">Changes show in every menu this plugin is in.</p>
        <PluginForm fields={fields} draft={draft} problems={problems} locked={locked} onChange={setDraft} />
      </div>
      <footer class="flex items-center gap-2 border-t border-border pt-3">
        {own && (remove
          ? <Button class="text-bad" onClick={() => { plugins.edit(`Delete “${entry.label}”`, (x) => x.deleteEntry(iri)); onClose() }}>Delete from the catalog and all menus</Button>
          : <Button variant="danger" onClick={() => setRemove(true)}><Trash2 size={14} />Delete…</Button>)}
        <span class="flex-1" />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" id="dk-plugin-save" disabled={busy} onClick={save}>Save</Button>
      </footer>
    </Dialog>
  )
}

export function AddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (e: Entry) => void }) {
  const [mode, setMode] = useState<'address' | 'manifest'>('address')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<{ found: Found; note: string | null } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [fields, setFields] = useState<ShapeField[]>([])
  const [problems, setProblems] = useState<Problem[]>([])

  const look = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await inspect(text, hasFeature)
      const f = pluginFields(r.found.graph.any(sym(r.found.subject), sym(KIND))?.value ?? null)
      setFields(f)
      setDraft(readDraft(r.found.graph, r.found.subject, f))
      setFound(r)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  const add = async () => {
    const { graph, subject, source } = found!.found
    setBusy(true)
    const bad = await checkPlugin(graph, draft!, fields)
    setProblems(bad)
    setBusy(false)
    if (bad.length) return
    const copy = graphOf(graph.statements.slice())
    writeDraft(copy, structuredClone(draft!), fields, docOf(subject))
    const r = plugins.edit('Add a plugin', (x) => x.addEntry(copy, subject, AVAILABLE, source))
    if (r.ok) onAdded(plugins.model!.entry(r.value))
    else setError(r.error)
  }

  return (
    <Dialog title="Add your own plugin" icon={<PackagePlus size={17} />} onClose={onClose} class="flex max-h-[80vh] flex-col">
      <div class="min-h-0 flex-1 overflow-auto px-1 pb-2">
        {!found ? (
          <form id="dk-add-form" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) void look() }}>
            <Segmented value={mode} onChange={(v) => { setMode(v); setText(''); setError(null) }} options={[{ value: 'address', label: 'By address' }, { value: 'manifest', label: 'By manifest' }]} />
            {mode === 'address' ? (
              <Field label="Address" hint="The page of a web app, or a plugin manifest (Turtle) on the web. It is fetched once, without your login.">
                <Input mono class="w-full" value={text} placeholder="https://" id="dk-add-address" onInput={(e) => setText((e.target as HTMLInputElement).value)} />
              </Field>
            ) : (
              <Field label="Manifest" hint="Turtle with one ui:Plugin, as in Data Kitchen's plugins folder.">
                <Textarea rows={9} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
              </Field>
            )}
            <Muted class="text-sm">Web apps open outside Data Kitchen and get neither your login nor your pod. Components run only if they are bundled with the app.</Muted>
          </form>
        ) : (
          <>
            {found.note && <p class="mb-3 flex items-start gap-1.5 text-base text-warn"><CircleAlert size={15} class="mt-0.5 shrink-0" />{found.note}</p>}
            <PluginForm fields={fields} draft={draft!} problems={problems} locked={found.found.entry.kind === 'link' ? [KIND] : [KIND, URL_]} onChange={setDraft} />
          </>
        )}
        {error && <div class="mt-3"><ErrorText>{error}</ErrorText></div>}
      </div>
      <footer class="flex items-center justify-end gap-2 border-t border-border pt-3">
        {busy && <Spinner />}
        {found && <Button onClick={() => { setFound(null); setProblems([]); setError(null) }}>Back</Button>}
        {!found ? <Button variant="primary" id="dk-add-look" disabled={busy || !text.trim()} onClick={look}>Continue</Button>
          : <Button variant="primary" id="dk-add-plugin" disabled={busy} onClick={add}>Add to catalog</Button>}
      </footer>
    </Dialog>
  )
}

export function StorageDialog({ onClose }: { onClose: () => void }) {
  const p = usePlugins()
  const s = useStore()
  const [place, setPlace] = useState<'mac' | 'pod'>(p.prefs.folder ? 'pod' : 'mac')
  const [folder, setFolder] = useState(p.prefs.folder)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (!folder && s.localBase) setFolder(s.localBase + 'settings/data-kitchen/') }, [])
  const changed = (place === 'mac' ? '' : folder.trim()) !== p.prefs.folder
  const apply = async () => {
    setBusy(true)
    setError(null)
    try {
      await plugins.useFolder(place === 'mac' ? '' : folder)
      store.toast('success', place === 'mac' ? 'The menus are stored on this Mac.' : 'The menus are stored on your pod.')
      onClose()
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  return (
    <Dialog title="Menu options" icon={<SlidersHorizontal size={17} />} onClose={onClose}>
      <Switch label="Show the menu row under the address bar" checked={p.prefs.bar} onChange={(bar) => void p.savePrefs({ bar })} />
      <Switch label="Load the icons of web apps (each site is asked once, without your login)" checked={p.prefs.icons} onChange={(icons) => void p.savePrefs({ icons })} />
      <h3 class="mt-4 mb-1.5 text-base font-medium">Where menus and catalog are stored</h3>
      <Segmented value={place} onChange={setPlace} options={[{ value: 'mac', label: 'This Mac' }, { value: 'pod', label: 'A pod' }]} />
      {place === 'pod' && (
        <Field label="Folder" hint="You need to be logged in with write access. If the folder already has menus, those are used; otherwise the shipped defaults are written there.">
          <Input mono class="w-full" value={folder} onInput={(e) => setFolder((e.target as HTMLInputElement).value)} />
        </Field>
      )}
      {place === 'pod' && !s.auth.webId && <Muted class="text-sm">You are not logged in.</Muted>}
      {error && <ErrorText>{error}</ErrorText>}
      <div class="mt-4 flex items-center justify-end gap-2">
        {busy && <Spinner />}
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" disabled={busy || !changed || (place === 'pod' && !folder.trim())} onClick={apply}>Use this place</Button>
      </div>
    </Dialog>
  )
}
