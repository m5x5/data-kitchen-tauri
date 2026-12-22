/** Settings of single plugins, as forms drawn from their SHACL shapes. */
import { useEffect, useState } from 'preact/hooks'
import { SlidersHorizontal, TriangleAlert } from 'lucide-preact'
import { store } from '../../store'
import { openPage } from '../../ui/App'
import { Button, ErrorText, Muted, Page, PageTitle, Section, Spinner } from '../../ui/kit'
import { loadDoc, updateDoc } from '../media/doc'
import type { PageProps } from '../types'
import type { Draft } from './form'
import { docOf } from './rdf'
import { storagePath } from './files'
import { hasFeature } from './run'
import { FORMS, openForm, saveForm, type OpenForm, type SettingsForm } from './settings'
import { ShapeForm } from './ShapeForm'
import type { Problem } from './shacl'
import { macStorage } from './storage'

export function PluginSettingsPage({ tab }: PageProps) {
  const wanted = tab.history.current?.split('#')[1]
  useEffect(() => { if (wanted) setTimeout(() => document.getElementById('plugin-' + wanted)?.scrollIntoView({ block: 'start' }), 300) }, [wanted])
  return (
    <Page>
      <PageTitle><SlidersHorizontal size={22} class="text-accent" />Plugin settings</PageTitle>
      <Muted>These forms come from the SHACL shapes Data Kitchen ships with its plugins. Everything is checked against the shape before it is saved, on this Mac only.</Muted>
      {FORMS.map((f) => (hasFeature(f.id) ? <Form key={f.id} form={f} /> : (
        <Section key={f.id} title={f.title} id={'plugin-' + f.id}>
          <p class="flex items-center gap-1.5 text-muted"><TriangleAlert size={14} />Unavailable: this part of Data Kitchen is not built into this version yet.</p>
        </Section>
      )))}
    </Page>
  )
}

function Form({ form }: { form: SettingsForm }) {
  const [open, setOpen] = useState<OpenForm | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [problems, setProblems] = useState<Problem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const load = async () => {
    setError(null)
    setProblems([])
    try {
      const o = openForm(form, await macStorage.read(storagePath(docOf(form.subject))!), await loadDoc())
      setOpen(o)
      setDraft(o.draft)
      setDirty(false)
    } catch (e) { setError(`These settings could not be read: ${(e as Error).message}`) }
  }
  useEffect(() => { void load() }, [])
  const save = async () => {
    try {
      const { validator } = await import('./shacl')
      const r = await saveForm(open!, draft!, await loadDoc(), validator)
      setProblems(r.problems)
      if (!('patch' in r)) return
      await macStorage.write(r.path, r.turtle)
      updateDoc(() => r.patch)
      store.toast('success', `${form.title} settings saved`)
      await load()
    } catch (e) { setError(`Not saved: ${(e as Error).message}`) }
  }
  return (
    <Section title={form.title} id={'plugin-' + form.id}>
      {error && <ErrorText>{error}</ErrorText>}
      {!open || !draft ? !error && <Spinner /> : (
        <form onSubmit={(e) => { e.preventDefault(); void save() }}>
          <ShapeForm fields={open.fields} draft={draft} problems={problems} onChange={(d) => { setDraft(d); setDirty(true) }} />
          {open.notUsed.length > 0 && <Muted class="mt-3 text-sm">Kept in the file but not used by this app: {open.notUsed.join(', ')}.</Muted>}
          <div class="mt-4 flex items-center gap-2">
            <Button variant="primary" type="submit" disabled={!dirty}>Save</Button>
            <Button disabled={!dirty} onClick={() => void load()}>Discard changes</Button>
            <span class="flex-1" />
            <Button variant="ghost" onClick={() => openPage('kitchen:' + form.id)}>Open {form.title}</Button>
          </div>
        </form>
      )}
    </Section>
  )
}
