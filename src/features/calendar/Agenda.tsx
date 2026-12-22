import { useState } from 'preact/hooks'
import { ChevronDown, ChevronRight, Repeat, TriangleAlert } from 'lucide-preact'
import { Muted } from '../../ui/kit'
import { OutLink } from '../media/ui'
import { hostOf } from '../media/net'
import { onDay } from './ics'
import type { SourcedEvent } from './sources'

const hm = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

export function EventRow({ e }: { e: SourcedEvent }) {
  const [open, setOpen] = useState(false)
  const sameDay = onDay({ ...e, end: e.start }, e.end) || e.end.getTime() - e.start.getTime() < 86_400_000
  const when = e.allDay ? 'All day' : `${hm(e.start)}${e.end > e.start ? `–${hm(e.end)}` : ''}`
  return (
    <li class="dk-event">
      <button type="button" aria-expanded={open} class="flex w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring" onClick={() => setOpen(!open)}>
        <span class="w-24 shrink-0 text-sm text-muted tabular-nums">{when}</span>
        <span class="min-w-0 flex-1"><span class="block truncate font-medium">{e.title}</span><span class="block truncate text-xs text-muted">{e.source}</span></span>
        {e.recurring && <Repeat size={12} class="self-center text-muted" aria-label="Repeats" />}
        {open ? <ChevronDown size={14} class="self-center text-muted" /> : <ChevronRight size={14} class="self-center text-muted" />}
      </button>
      {open && (
        <div class="mb-2 ml-29 text-sm select-text">
          {!sameDay && <p>Until {e.end.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: e.allDay ? undefined : 'short' })}</p>}
          {e.location && !/^https?:/.test(e.location) && <p>{e.location}</p>}
          {e.url && <p><OutLink href={e.url}>{hostOf(e.url)}</OutLink></p>}
          {e.description && <p class="mt-1 max-h-60 overflow-y-auto whitespace-pre-line text-muted [overflow-wrap:anywhere]">{e.description}</p>}
          {e.partial && <p class="mt-1 flex items-center gap-1.5 text-warn"><TriangleAlert size={13} />This event has a repetition or time zone the app cannot read, so dates may be missing or shifted.</p>}
        </div>
      )}
    </li>
  )
}

/** Events grouped by day. A running event is listed under its first shown day. */
export function Agenda({ events, from, empty }: { events: SourcedEvent[]; from: Date; empty: string }) {
  const groups = new Map<string, { day: Date; list: SourcedEvent[] }>()
  for (const e of events) {
    const d = e.start < from ? from : e.start
    const k = d.toDateString()
    groups.set(k, { day: d, list: [...(groups.get(k)?.list ?? []), e] })
  }
  if (!groups.size) return <Muted>{empty}</Muted>
  const today = new Date().toDateString()
  return (
    <div class="dk-agenda">
      {[...groups].map(([k, g]) => (
        <section key={k} class="mb-3">
          <h3 class="mb-0.5 px-2 text-sm font-semibold">{k === today ? 'Today' : g.day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
          <ul>{g.list.map((e) => <EventRow key={e.source + e.id} e={e} />)}</ul>
        </section>
      ))}
    </div>
  )
}
