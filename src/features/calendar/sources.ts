import { useEffect, useMemo, useState } from 'preact/hooks'
import { updateDoc, useDoc } from '../media/doc'
import type { CalendarSource } from '../media/model'
import { eachLimited, fetchText, hostOf, safeHttpUrl } from '../media/net'
import { Doc, NS, parseTurtle, type ParseTurtle } from '../media/rdf'
import { readCalendar, type CalendarEvent } from './ics'
import ttl from './data/calendar-settings.ttl?raw'

const BASE = 'https://data-kitchen.invalid/calendar-settings.ttl'
const NAMES: Record<string, string> = { SolidCG: 'Solid Community Group (W3C)', LWS: 'Linked Web Storage group (W3C)', Extra: 'Solid community calendar (Google)' }

/** The public calendars the original shows, named after their own entries in the file. */
export function parseSources(parse: ParseTurtle, text: string): CalendarSource[] {
  const d = new Doc(parse(text, BASE))
  return d.all(BASE + '#All', NS.dct + 'source').map((url) => {
    const own = d.subjects(NS.dct + 'source', url).map((s) => s.split('#').pop()!).find((s) => s !== 'All')
    return { url: safeHttpUrl(url), label: (own && NAMES[own]) || own || hostOf(url) }
  }).filter((s) => s.url)
}

/** Calendar apps hand out webcal:// addresses; they are https. */
export const calendarUrl = (text: string) => { const t = text.trim().replace(/^webcals?:\/\//i, 'https://'); return safeHttpUrl(/^[a-z]+:/i.test(t) ? t : `https://${t}`) }

let original: CalendarSource[] | null = null
export function useSources() {
  const doc = useDoc()
  return { sources: doc ? doc.calendars ?? (original ??= parseSources(parseTurtle, ttl)) : null, edited: !!doc?.calendars, save: (calendars: CalendarSource[] | null) => updateDoc(() => ({ calendars })) }
}

const cache = new Map<string, { at: number; text: string }>()
export async function loadIcs(url: string, force = false): Promise<string> {
  const hit = cache.get(url)
  if (hit && !force && Date.now() - hit.at < 10 * 60_000) return hit.text
  const { text } = await fetchText(url, 'text/calendar, */*;q=0.5')
  cache.set(url, { at: Date.now(), text })
  return text
}

export interface SourcedEvent extends CalendarEvent { source: string }

export function useEvents(sources: CalendarSource[] | null, from: Date, to: Date) {
  const key = (sources ?? []).map((s) => s.url).join(' ')
  const [st, set] = useState<{ key: string; texts: { label: string; text: string }[]; failed: string[]; pending: number }>({ key: '', texts: [], failed: [], pending: 0 })
  const [run, setRun] = useState({ n: 0, force: false })
  useEffect(() => {
    if (!sources) return
    let live = true
    set({ key, texts: [], failed: [], pending: sources.length })
    void eachLimited(sources, 3, async (s) => {
      try {
        const text = await loadIcs(s.url, run.force)
        readCalendar(text, new Date(0), new Date(0))
        if (live) set((c) => ({ ...c, texts: [...c.texts, { label: s.label, text }], pending: c.pending - 1 }))
      } catch (e) {
        if (live) set((c) => ({ ...c, failed: [...c.failed, `${s.label}: ${(e as Error).message}`], pending: c.pending - 1 }))
      }
    })
    return () => { live = false }
  }, [key, !sources, run])
  const cur = st.key === key && !!sources
  const events = useMemo((): SourcedEvent[] => (cur ? st.texts : [])
    .flatMap((t) => readCalendar(t.text, from, to).map((e) => ({ ...e, source: t.label })))
    .sort((a, b) => a.start.getTime() - b.start.getTime()), [st.texts, cur, from.getTime(), to.getTime()])
  return { events, failed: cur ? st.failed : [], loading: !cur || st.pending > 0, reload: () => setRun((r) => ({ n: r.n + 1, force: true })) }
}
