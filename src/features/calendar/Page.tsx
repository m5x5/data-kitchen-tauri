import { useMemo, useState } from 'preact/hooks'
import { CalendarDays, ChevronLeft, ChevronRight, Plus, RotateCw, Settings2, Trash2 } from 'lucide-preact'
import { Button, Dialog, ErrorText, IconButton, Input, Spinner, cn } from '../../ui/kit'
import type { CalendarSource } from '../media/model'
import { hostOf } from '../media/net'
import { FullPage, FullTitle, ServiceNote } from '../media/ui'
import { Agenda } from './Agenda'
import { monthGrid, onDay, readCalendar } from './ics'
import { calendarUrl, loadIcs, useEvents, useSources } from './sources'

function SourcesDialog({ sources, edited, save, onClose }: { sources: CalendarSource[]; edited: boolean; save: (s: CalendarSource[] | null) => void; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const add = async (e: Event) => {
    e.preventDefault()
    const u = calendarUrl(url)
    if (!u) return setError('Enter the address of an .ics calendar.')
    if (sources.some((s) => s.url === u)) return setError('This calendar is already in the list.')
    setBusy(true); setError(null)
    try {
      const text = await loadIcs(u, true)
      readCalendar(text, new Date(0), new Date(0))
      save([...sources, { url: u, label: label.trim() || /^X-WR-CALNAME:(.+)$/m.exec(text)?.[1].trim() || hostOf(u) }])
      setUrl(''); setLabel('')
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }
  return (
    <Dialog title="Calendars" icon={<CalendarDays size={17} />} id="dk-calendars" onClose={onClose} class="w-150">
      <ul class="divide-y divide-border rounded-lg border border-border">
        {sources.map((s) => (
          <li key={s.url} class="flex items-center gap-2 py-1.5 pr-2 pl-3">
            <span class="min-w-0 flex-1"><b class="block truncate font-medium">{s.label}</b><span class="block truncate text-xs text-muted">{hostOf(s.url)}</span></span>
            <IconButton label={`Remove ${s.label}`} size="icon-sm" variant="danger" onClick={() => save(sources.filter((x) => x !== s))}><Trash2 size={14} /></IconButton>
          </li>
        ))}
        {!sources.length && <li class="p-3 text-muted">No calendars.</li>}
      </ul>
      <form class="mt-3 flex gap-2" onSubmit={add}>
        <Input class="w-36" type="text" aria-label="Name of the calendar" placeholder="Name (optional)" value={label} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
        <Input class="flex-1" type="text" aria-label="Address of an .ics calendar" placeholder="Address of an .ics calendar" value={url} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
        <Button type="submit" variant="primary" disabled={busy || !url.trim()}>{busy ? <Spinner /> : <Plus size={14} />}Add</Button>
      </form>
      {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      <div class="mt-3 flex items-start gap-3"><ServiceNote class="flex-1">Calendars are only read. A private calendar address works like a password; it is saved on this Mac only and sent only to its own server.</ServiceNote><Button disabled={!edited} onClick={() => save(null)}>Restore the original list</Button></div>
    </Dialog>
  )
}

export default function CalendarPage() {
  const { sources, edited, save } = useSources()
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [day, setDay] = useState<Date | null>(null)
  const [editing, setEditing] = useState(false)
  const grid = useMemo(() => monthGrid(month.getFullYear(), month.getMonth()), [month])
  const end = useMemo(() => new Date(grid[41].getFullYear(), grid[41].getMonth(), grid[41].getDate() + 1), [grid])
  const { events, failed, loading, reload } = useEvents(sources, grid[0], end)
  const today = new Date()
  const step = (n: number) => { setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); setDay(null) }
  const thisMonth = month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth()
  const from = day ?? (thisMonth ? new Date(today.getFullYear(), today.getMonth(), today.getDate()) : month)
  const until = new Date(month.getFullYear(), month.getMonth() + 1, 1)
  const listed = day ? events.filter((e) => onDay(e, day)) : events.filter((e) => e.start < until && (e.end > from || e.start >= from))
  return (
    <FullPage
      id="dk-calendar"
      header={<>
        <FullTitle icon={<CalendarDays size={18} />}>Calendar</FullTitle>
        <div class="flex items-center gap-1">
          <IconButton label="Previous month" onClick={() => step(-1)}><ChevronLeft size={17} /></IconButton>
          <b class="dk-month w-36 text-center font-medium">{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</b>
          <IconButton label="Next month" onClick={() => step(1)}><ChevronRight size={17} /></IconButton>
          <Button size="sm" onClick={() => { setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); setDay(null) }}>Today</Button>
        </div>
        <Button size="sm" disabled={!sources} onClick={() => setEditing(true)}><Settings2 size={13} />Calendars</Button>
        <IconButton label="Reload the calendars" size="icon-sm" onClick={reload}>{loading ? <Spinner size={13} /> : <RotateCw size={13} />}</IconButton>
        <ServiceNote class="ml-auto">{sources?.length ? `From ${[...new Set(sources.map((s) => hostOf(s.url)))].join(', ')}` : ''}</ServiceNote>
      </>}
    >
      <div class="flex min-h-0 flex-1 overflow-x-auto">
        <div class="flex min-w-120 flex-1 flex-col">
          <div class="grid grid-cols-7 border-b border-border bg-chrome-2 text-center text-xs text-muted">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d} class="py-1.5">{d}</span>)}</div>
          <div class="dk-month-grid grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
            {grid.map((d) => {
              const list = events.filter((e) => onDay(e, d))
              const isToday = d.toDateString() === today.toDateString()
              const sel = day?.toDateString() === d.toDateString()
              return (
                <button
                  key={d.getTime()} type="button" aria-pressed={sel} aria-label={`${d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}, ${list.length} event${list.length === 1 ? '' : 's'}`}
                  class={cn('flex min-h-0 min-w-0 flex-col items-stretch gap-0.5 overflow-hidden border-r border-b border-border p-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring', d.getMonth() !== month.getMonth() && 'bg-chrome-2 text-muted', sel ? 'bg-accent-soft' : 'hover:bg-hover')}
                  onClick={() => setDay(sel ? null : d)}
                >
                  <span class={cn('grid size-6 shrink-0 place-items-center rounded-full text-sm tabular-nums', isToday && 'bg-accent font-semibold text-accent-fg')}>{d.getDate()}</span>
                  {list.slice(0, 3).map((e) => <span key={e.source + e.id} class="truncate rounded bg-accent-soft px-1 text-xs text-accent">{e.title}</span>)}
                  {list.length > 3 && <span class="px-1 text-xs text-muted">{list.length - 3} more</span>}
                </button>
              )
            })}
          </div>
        </div>
        <section aria-label="Events" class="w-90 shrink-0 overflow-y-auto border-l border-border p-3">
          {failed.map((f) => <div key={f} class="mb-2 px-2"><ErrorText>{f}</ErrorText></div>)}
          {loading && !events.length
            ? <p aria-live="polite" data-busy class="flex items-center gap-2 px-2 text-muted"><Spinner />Loading calendars…</p>
            : <Agenda events={listed} from={from} empty={sources?.length ? (day ? 'No events on this day.' : 'No more events this month.') : 'Add a calendar to see events.'} />}
        </section>
      </div>
      {editing && sources && <SourcesDialog sources={sources} edited={edited} save={save} onClose={() => setEditing(false)} />}
    </FullPage>
  )
}
