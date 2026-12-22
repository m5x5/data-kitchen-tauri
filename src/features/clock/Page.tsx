import { useMemo, useState } from 'preact/hooks'
import { Clock, X } from 'lucide-preact'
import { IconButton, Muted, Page, PageTitle, Spinner } from '../../ui/kit'
import { updateDoc, useDoc } from '../media/doc'
import { SearchBox, ServiceNote } from '../media/ui'
import { allZones, dateIn, findZones, localZone, offsetMinutes, offsetText, timeIn, useNow, zoneName } from './time'

export default function ClockPage() {
  const now = useNow()
  const doc = useDoc()
  const [q, setQ] = useState('')
  const zones = useMemo(allZones, [])
  if (!doc) return <Page><Spinner /></Page>
  const here = localZone()
  const hits = findZones(q, zones).filter((z) => !doc.clocks.includes(z))
  const row = (zone: string, removable: boolean) => (
    <li key={zone} class="flex items-center gap-4 py-2.5 pr-2 pl-4">
      <div class="min-w-0 flex-1"><p class="truncate font-medium">{zoneName(zone)}</p><p class="text-sm text-muted">{offsetText(offsetMinutes(now, zone))} · {dateIn(now, zone)}</p></div>
      <time class="text-[26px] font-light tabular-nums">{timeIn(now, zone)}</time>
      <span class="w-8">{removable && <IconButton label={`Remove ${zoneName(zone)}`} size="icon-sm" onClick={() => updateDoc((d) => ({ clocks: d.clocks.filter((z) => z !== zone) }))}><X size={14} /></IconButton>}</span>
    </li>
  )
  return (
    <Page>
      <div id="dk-clock">
        <PageTitle><Clock size={24} class="text-accent" />Clock</PageTitle>
        <time class="dk-time mt-5 block text-[76px]/none font-light tracking-tight tabular-nums">{timeIn(now, undefined, true)}</time>
        <p class="mt-2 text-[16px] text-muted">{now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · {zoneName(here)}, {offsetText(offsetMinutes(now, here))}</p>
        <ul class="mt-7 divide-y divide-border rounded-xl border border-border bg-chrome-2">{row('UTC', false)}{doc.clocks.map((z) => row(z, true))}</ul>
        <div class="mt-4 max-w-90">
          <SearchBox live placeholder="Add a city or time zone" value={q} onSubmit={setQ} />
          {q && !hits.length && <Muted class="mt-2 text-sm">No time zone with this name. Try the largest city nearby.</Muted>}
          {hits.length > 0 && <ul class="mt-1.5 overflow-hidden rounded-lg border border-border">{hits.map((z) => (
            <li key={z}><button type="button" class="dk-zone-hit flex w-full justify-between px-3 py-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => { updateDoc((d) => ({ clocks: [...d.clocks, z] })); setQ('') }}><span>{z.replace(/_/g, ' ')}</span><span class="text-muted">{offsetText(offsetMinutes(now, z))}</span></button></li>
          ))}</ul>}
        </div>
        <ServiceNote class="mt-4">Uses this Mac’s clock. Nothing is loaded from the internet.</ServiceNote>
      </div>
    </Page>
  )
}
