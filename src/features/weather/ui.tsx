import { useState } from 'preact/hooks'
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudAlert, CloudRain, CloudSnow, CloudSun, MapPin, Moon, Search, Sun } from 'lucide-preact'
import { Button, ErrorText, Input, Muted, Spinner } from '../../ui/kit'
import { updateDoc } from '../media/doc'
import type { MediaDoc, Place } from '../media/model'
import { OutLink, ServiceNote, useLoad } from '../media/ui'
import { findPlaces, loadForecast, sky } from './weather'

export function SkyIcon({ code, day = true, size = 20 }: { code: number; day?: boolean; size?: number }) {
  const s = sky(code)
  const Icon = { clear: day ? Sun : Moon, partly: day ? CloudSun : CloudMoon, cloud: Cloud, fog: CloudFog, drizzle: CloudDrizzle, rain: CloudRain, snow: CloudSnow, storm: CloudLightning, unknown: CloudAlert }[s.sky]
  return <Icon size={size} strokeWidth={1.6} role="img" aria-label={s.text} class="shrink-0 text-accent" />
}

export const setPlace = (place: Place | null) => updateDoc((d) => ({ weather: { ...d.weather, place } }))

/** The user names the place. Nothing is detected or guessed. */
export function PlaceSearch({ onDone }: { onDone?: () => void }) {
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const r = useLoad(asked, (signal) => findPlaces(asked!, signal))
  return (
    <div class="dk-place max-w-110">
      <form class="flex gap-2" onSubmit={(e) => { e.preventDefault(); setAsked(text.trim() || null) }}>
        <Input class="flex-1" type="text" aria-label="Town or city" placeholder="Town or city" value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        <Button type="submit" variant="primary" disabled={!text.trim()}><Search size={14} />Find</Button>
      </form>
      {r.loading && <p aria-live="polite" data-busy class="mt-2 flex items-center gap-2 text-sm text-muted"><Spinner size={12} />Asking Open-Meteo…</p>}
      {r.error && <div class="mt-2"><ErrorText>{r.error}</ErrorText></div>}
      {r.data && !r.data.length && <Muted class="mt-2 text-sm">No place with this name.</Muted>}
      {!!r.data?.length && (
        <ul class="mt-2 overflow-hidden rounded-lg border border-border">
          {r.data.map((p) => (
            <li key={`${p.lat},${p.lon}`} class="border-b border-border last:border-b-0">
              <button type="button" class="dk-place-hit flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => { setPlace(p); onDone?.() }}><MapPin size={14} class="text-muted" />{p.name}</button>
            </li>
          ))}
        </ul>
      )}
      <ServiceNote class="mt-2">The name you type goes to Open-Meteo, later the coordinates of the place you choose. The app never looks up where you are.</ServiceNote>
    </div>
  )
}

export function useForecast(w: MediaDoc['weather'] | undefined) {
  const p = w?.place
  return useLoad(p ? `${p.lat},${p.lon},${w.units}` : null, (signal) => loadForecast(p!, w!.units, signal))
}
export const deg = (n: number) => `${Math.round(n)}°`

export const OpenMeteo = () => <ServiceNote>Weather data by <OutLink href="https://open-meteo.com/" class="text-xs">Open-Meteo.com</OutLink> (CC BY 4.0)</ServiceNote>
