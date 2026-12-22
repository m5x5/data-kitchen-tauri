import { useState } from 'preact/hooks'
import { CloudSun, MapPin } from 'lucide-preact'
import { Button, ErrorText, Muted, Page, PageTitle, Segmented, Spinner } from '../../ui/kit'
import { updateDoc, useDoc } from '../media/doc'
import { deg, OpenMeteo, PlaceSearch, setPlace, SkyIcon, useForecast } from './ui'
import { sky } from './weather'

export default function WeatherPage() {
  const doc = useDoc()
  const w = doc?.weather
  const { data: f, error, loading, retry } = useForecast(w)
  const [change, setChange] = useState(false)
  if (!w) return <Page><Spinner /></Page>
  const low = f ? Math.min(...f.days.map((d) => d.min)) : 0
  const span = f ? Math.max(1, Math.max(...f.days.map((d) => d.max)) - low) : 1
  return (
    <Page>
      <div id="dk-weather">
        <div class="flex flex-wrap items-center gap-3">
          <PageTitle><CloudSun size={24} class="text-accent" />Weather</PageTitle>
          <span class="flex-1" />
          {w.place && <>
            <Segmented value={w.units} options={[{ value: 'celsius', label: '°C' }, { value: 'fahrenheit', label: '°F' }]} onChange={(units) => updateDoc((d) => ({ weather: { ...d.weather, units } }))} />
            <Button onClick={() => setChange(!change)} aria-expanded={change}><MapPin size={14} />Change place</Button>
          </>}
        </div>
        {(!w.place || change) && <div class="my-4">
          {!w.place && <Muted class="mb-3">Which place do you want the weather for?</Muted>}
          <PlaceSearch onDone={() => setChange(false)} />
          {w.place && <Button class="mt-2" onClick={() => { setPlace(null); setChange(false) }}>Forget {w.place.name}</Button>}
        </div>}
        {w.place && <>
          <h2 class="mt-4 text-[15px] font-medium text-muted">{w.place.name}</h2>
          {loading && <p aria-live="polite" data-busy class="mt-3 flex items-center gap-2 text-muted"><Spinner />Loading from Open-Meteo…</p>}
          {error && <div class="mt-3 flex flex-col items-start gap-2"><ErrorText>{error}</ErrorText><Button size="sm" onClick={retry}>Try again</Button></div>}
          {f && <>
            <div class="mt-2 flex items-center gap-5">
              <SkyIcon code={f.now.code} day={f.now.day} size={64} />
              <span class="dk-temp text-[56px]/none font-light tracking-tight tabular-nums">{deg(f.now.temp)}</span>
              <div>
                <p class="text-[16px] font-medium">{sky(f.now.code).text}</p>
                <p class="text-muted">Feels like {deg(f.now.feels)} · wind {Math.round(f.now.wind)} km/h · humidity {f.now.humidity} %</p>
              </div>
            </div>
            <h3 class="mt-7 mb-2 font-semibold">Next 24 hours</h3>
            <ol class="flex overflow-x-auto rounded-xl border border-border bg-chrome-2 py-3">
              {f.hours.map((h, i) => (
                <li key={i} class="flex w-14 shrink-0 flex-col items-center gap-1.5 text-sm tabular-nums">
                  <span class="text-muted">{i ? h.time : 'Now'}</span><SkyIcon code={h.code} day={h.day} /><b class="font-medium">{deg(h.temp)}</b>
                  <span class="text-xs text-muted" title="Chance of rain">{h.rain === null ? '–' : `${h.rain} %`}</span>
                </li>
              ))}
            </ol>
            <h3 class="mt-7 mb-2 font-semibold">Seven days</h3>
            <ol class="divide-y divide-border rounded-xl border border-border bg-chrome-2 px-4">
              {f.days.map((d, i) => (
                <li key={d.date} class="grid grid-cols-[110px_24px_1fr_52px_40px_minmax(80px,220px)_40px] items-center gap-3 py-2 tabular-nums">
                  <b class="font-medium">{i ? new Date(`${d.date}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : 'Today'}</b>
                  <SkyIcon code={d.code} /><span class="truncate text-muted">{sky(d.code).text}</span>
                  <span class="text-right text-sm text-muted" title="Chance of rain">{d.rain === null ? '' : `${d.rain} %`}</span>
                  <span class="text-right text-muted">{deg(d.min)}</span>
                  <span class="relative h-1.5 rounded-full bg-border" aria-hidden="true"><span class="absolute inset-y-0 rounded-full bg-accent" style={{ left: `${((d.min - low) / span) * 100}%`, right: `${100 - ((d.max - low) / span) * 100}%` }} /></span>
                  <span>{deg(d.max)}</span>
                </li>
              ))}
            </ol>
          </>}
          <div class="mt-4"><OpenMeteo /></div>
        </>}
      </div>
    </Page>
  )
}
