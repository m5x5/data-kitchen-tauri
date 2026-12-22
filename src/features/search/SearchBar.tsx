import { useState } from 'preact/hooks'
import { Search } from 'lucide-preact'
import { Button, Input, cn } from '../../ui/kit'
import { openWebPage } from '../web/open'
import { searchUrl } from './engines'
import { useEngines } from './useEngines'

/** Query field and engine choice. The result opens in a web tab, which has no access to the app. */
export function SearchBar({ class: c }: { class?: string }) {
  const { engines } = useEngines()
  const [q, setQ] = useState('')
  const [id, setId] = useState<string | null>(null)
  const engine = engines?.find((e) => e.id === id) ?? engines?.[0]
  return (
    <form role="search" class={cn('flex gap-2', c)} onSubmit={(e) => { e.preventDefault(); if (engine && q.trim()) openWebPage(searchUrl(engine, q)) }}>
      <Input class="h-9 min-w-0 flex-1" type="text" aria-label="Search the web" placeholder="Search the web" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      <select class="h-9 rounded-[7px] border border-border bg-input px-2 text-base focus:border-accent focus:ring-3 focus:ring-ring focus:outline-none" aria-label="Search engine" value={engine?.id} onChange={(e) => setId((e.target as HTMLSelectElement).value)}>
        {(engines ?? []).map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
      </select>
      <Button type="submit" variant="primary" class="h-9" disabled={!q.trim() || !engine}><Search size={14} />Search</Button>
    </form>
  )
}
