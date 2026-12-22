import { useState } from 'preact/hooks'
import { ArrowDown, ArrowUp, Plus, Search, Trash2 } from 'lucide-preact'
import { newId } from '../../core/config'
import { Button, ErrorText, H2, IconButton, Input, Page, PageTitle, Spinner } from '../../ui/kit'
import { validTemplate } from '../media/model'
import { hostOf } from '../media/net'
import { ServiceNote } from '../media/ui'
import { SearchBar } from './SearchBar'
import { useEngines } from './useEngines'

export default function SearchPage() {
  const { engines, edited, save } = useEngines()
  const [label, setLabel] = useState('')
  const [template, setTemplate] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!engines) return <Page><Spinner /></Page>
  const add = (e: Event) => {
    e.preventDefault()
    const t = template.trim()
    if (!validTemplate(t)) return setError('The address must start with https:// and contain {query} where the search words go.')
    save([...engines, { id: newId('engine'), label: label.trim() || hostOf(t.replace('{query}', '')), template: t }])
    setLabel(''); setTemplate(''); setError(null)
  }
  const swap = (i: number, j: number) => { const l = [...engines]; [l[i], l[j]] = [l[j], l[i]]; save(l) }
  return (
    <Page>
      <div id="dk-search">
        <PageTitle><Search size={24} class="text-accent" />Web search</PageTitle>
        <SearchBar class="mt-4" />
        <ServiceNote class="mt-2">The results open in a web tab, with the search engine’s own cookies there. Nothing is sent before you press Search.</ServiceNote>
        <H2>Search engines</H2>
        <ul class="dk-engines divide-y divide-border rounded-xl border border-border bg-chrome-2">
          {engines.map((e, i) => (
            <li key={e.id} class="flex items-center gap-2 py-1.5 pr-2 pl-4">
              <b class="w-32 truncate font-medium">{e.label}</b><span class="min-w-0 flex-1 truncate text-sm text-muted">{e.template}</span>
              <IconButton label={`Move ${e.label} up`} size="icon-sm" disabled={!i} onClick={() => swap(i, i - 1)}><ArrowUp size={14} /></IconButton>
              <IconButton label={`Move ${e.label} down`} size="icon-sm" disabled={i === engines.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown size={14} /></IconButton>
              <IconButton label={`Remove ${e.label}`} size="icon-sm" variant="danger" disabled={engines.length < 2} onClick={() => save(engines.filter((x) => x !== e))}><Trash2 size={14} /></IconButton>
            </li>
          ))}
        </ul>
        <form class="mt-3 flex gap-2" onSubmit={add}>
          <Input class="w-40" type="text" aria-label="Name of the search engine" placeholder="Name" value={label} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
          <Input class="flex-1" type="text" aria-label="Address with {query}" placeholder="https://example.org/search?q={query}" value={template} onInput={(e) => setTemplate((e.target as HTMLInputElement).value)} />
          <Button type="submit" disabled={!template.trim()}><Plus size={14} />Add</Button>
          <Button disabled={!edited} onClick={() => save(null)}>Restore the original list</Button>
        </form>
        {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      </div>
    </Page>
  )
}
