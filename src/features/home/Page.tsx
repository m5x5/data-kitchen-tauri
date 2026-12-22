import type { ComponentChildren } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { CalendarDays, ChevronRight, Clock, CloudSun, Newspaper } from 'lucide-preact'
import { Button, ErrorText, LinkButton, Muted, Segmented, Spinner } from '../../ui/kit'
import { Agenda } from '../calendar/Agenda'
import { useEvents, useSources } from '../calendar/sources'
import { dateIn, timeIn, useNow, zoneName } from '../clock/time'
import { useDoc } from '../media/doc'
import type { Story } from '../news/feeds'
import { Reader } from '../news/Reader'
import { StoryList, useStories } from '../news/Stories'
import { useFeeds } from '../news/useFeeds'
import { SearchBar } from '../search/SearchBar'
import { go } from '../shared'
import { deg, OpenMeteo, PlaceSearch, SkyIcon, useForecast } from '../weather/ui'
import { sky } from '../weather/weather'

function Panel({ title, icon, page, children, class: c }: { title: string; icon: ComponentChildren; page: string; children: ComponentChildren; class?: string }) {
  return (
    <section aria-label={title} class={'rounded-xl border border-border bg-chrome-2 ' + (c ?? '')}>
      <h2 class="flex items-center gap-2 border-b border-border px-4 py-2 text-base font-semibold [&>svg]:text-accent">
        {icon}<span class="flex-1">{title}</span>
        <LinkButton class="flex items-center text-sm font-normal" aria-label={`Open ${title}`} onClick={go(`kitchen:${page}`)}>Open<ChevronRight size={13} /></LinkButton>
      </h2>
      {children}
    </section>
  )
}

function ClockPanel() {
  const now = useNow('minute')
  const doc = useDoc()
  return (
    <Panel title="Clock" icon={<Clock size={15} />} page="clock">
      <div class="px-4 py-3">
        <time class="dk-home-time text-[40px]/none font-light tabular-nums">{timeIn(now)}</time>
        <p class="mt-1 text-muted">{now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <ul class="mt-2 text-sm">{['UTC', ...(doc?.clocks ?? [])].map((z) => <li key={z} class="flex gap-2 py-0.5"><span class="flex-1 truncate">{zoneName(z)}</span><span class="text-muted">{dateIn(now, z)}</span><span class="w-11 text-right tabular-nums">{timeIn(now, z)}</span></li>)}</ul>
      </div>
    </Panel>
  )
}

function WeatherPanel() {
  const w = useDoc()?.weather
  const { data: f, error, loading, retry } = useForecast(w)
  return (
    <Panel title="Weather" icon={<CloudSun size={15} />} page="weather">
      <div class="px-4 py-3">
        {w && !w.place && <PlaceSearch />}
        {w?.place && <>
          <p class="truncate text-muted">{w.place.name}</p>
          {loading && <p aria-live="polite" data-busy class="mt-2 flex items-center gap-2 text-sm text-muted"><Spinner size={12} />Loading…</p>}
          {error && <div class="mt-2 flex flex-col items-start gap-2"><ErrorText>{error}</ErrorText><Button size="sm" onClick={retry}>Try again</Button></div>}
          {f && <>
            <div class="mt-1 flex items-center gap-3"><SkyIcon code={f.now.code} day={f.now.day} size={34} /><span class="text-[32px]/none font-light tabular-nums">{deg(f.now.temp)}</span><span>{sky(f.now.code).text}</span></div>
            <ol class="mt-3 flex justify-between text-center text-sm tabular-nums">{f.days.slice(0, 5).map((d, i) => <li key={d.date} class="flex flex-col items-center gap-1"><span class="text-xs text-muted">{i ? new Date(`${d.date}T12:00`).toLocaleDateString('en-GB', { weekday: 'short' }) : 'Today'}</span><SkyIcon code={d.code} size={17} /><span>{deg(d.max)} <span class="text-muted">{deg(d.min)}</span></span></li>)}</ol>
          </>}
          <div class="mt-2"><OpenMeteo /></div>
        </>}
      </div>
    </Panel>
  )
}

function CalendarPanel() {
  const { sources } = useSources()
  const [from, to] = useMemo(() => { const d = new Date(); return [new Date(d.getFullYear(), d.getMonth(), d.getDate()), new Date(d.getFullYear(), d.getMonth(), d.getDate() + 14)] }, [])
  const { events, failed, loading } = useEvents(sources, from, to)
  return (
    <Panel title="Calendar" icon={<CalendarDays size={15} />} page="calendar">
      <div class="px-2 py-2.5">
        {failed.map((f) => <div key={f} class="mb-1 px-2"><ErrorText>{f}</ErrorText></div>)}
        {loading && !events.length ? <p aria-live="polite" data-busy class="flex items-center gap-2 px-2 text-sm text-muted"><Spinner size={12} />Loading calendars…</p> : <div class="[&>p]:px-2"><Agenda events={events.slice(0, 8)} from={from} empty="Nothing in the next two weeks." /></div>}
      </div>
    </Panel>
  )
}

function NewsPanel() {
  const { list } = useFeeds()
  const [topic, setTopic] = useState<string | null>(null)
  const [story, setStory] = useState<Story | null>(null)
  const t = list?.topics.find((x) => x.id === topic) ?? list?.topics[0]
  const stories = useStories((list?.feeds ?? []).filter((f) => f.topic === t?.id))
  if (story) return <section class="flex min-w-0 flex-col rounded-xl border border-border bg-bg"><Reader key={story.id} story={story} back onClose={() => setStory(null)} /></section>
  return (
    <Panel title="News" icon={<Newspaper size={15} />} page="news" class="min-w-0">
      {list && <div class="overflow-x-auto px-4 py-2.5"><Segmented value={t?.id ?? ''} options={list.topics.map((x) => ({ value: x.id, label: x.label }))} onChange={setTopic} /></div>}
      {list && !stories.total ? <Muted class="px-4 pb-4">No feeds in this topic.</Muted> : <StoryList data={stories} onOpen={setStory} showSource />}
    </Panel>
  )
}

/** The dashboard. Everything here is loaded when the page is opened, not at start-up. */
export default function HomePage() {
  return (
    <div id="dk-home" class="mx-auto max-w-300 text-base">
      <SearchBar class="mb-4" />
      <div class="grid grid-cols-[minmax(270px,330px)_minmax(0,1fr)] items-start gap-4">
        <div class="flex flex-col gap-4"><ClockPanel /><WeatherPanel /><CalendarPanel /></div>
        <NewsPanel />
      </div>
    </div>
  )
}
