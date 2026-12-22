/**
 * Weather from Open-Meteo. The weather codes follow sol-components 3.0.2, web/sol-weather.js
 * (MIT, Copyright (c) 2026 Jeff Zucker).
 */
import type { MediaDoc, Place } from '../media/model'
import { fetchJson } from '../media/net'

export type Units = MediaDoc['weather']['units']
export type Sky = 'clear' | 'partly' | 'cloud' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm' | 'unknown'

const CODES: Record<number, [string, Sky]> = {
  0: ['Clear sky', 'clear'], 1: ['Mainly clear', 'partly'], 2: ['Partly cloudy', 'partly'], 3: ['Overcast', 'cloud'],
  45: ['Fog', 'fog'], 48: ['Rime fog', 'fog'], 51: ['Light drizzle', 'drizzle'], 53: ['Moderate drizzle', 'drizzle'], 55: ['Dense drizzle', 'drizzle'],
  56: ['Light freezing drizzle', 'drizzle'], 57: ['Dense freezing drizzle', 'drizzle'], 61: ['Slight rain', 'rain'], 63: ['Moderate rain', 'rain'], 65: ['Heavy rain', 'rain'],
  66: ['Light freezing rain', 'rain'], 67: ['Heavy freezing rain', 'rain'], 71: ['Slight snow', 'snow'], 73: ['Moderate snow', 'snow'], 75: ['Heavy snow', 'snow'], 77: ['Snow grains', 'snow'],
  80: ['Slight rain showers', 'rain'], 81: ['Moderate rain showers', 'rain'], 82: ['Violent rain showers', 'rain'], 85: ['Slight snow showers', 'snow'], 86: ['Heavy snow showers', 'snow'],
  95: ['Thunderstorm', 'storm'], 96: ['Thunderstorm with hail', 'storm'], 99: ['Severe thunderstorm with hail', 'storm'],
}
export const sky = (code: number): { text: string; sky: Sky } => ({ text: CODES[code]?.[0] ?? 'Unknown', sky: CODES[code]?.[1] ?? 'unknown' })

export interface Forecast {
  now: { temp: number; feels: number; code: number; day: boolean; wind: number; humidity: number }
  /** `time` is the place's own wall clock, e.g. "14:00". */
  hours: { time: string; temp: number; rain: number | null; code: number; day: boolean }[]
  days: { date: string; min: number; max: number; rain: number | null; code: number }[]
}

export function forecastUrl(p: Place, units: Units): string {
  const q = new URLSearchParams({
    // Two decimals (about 1 km) are enough for a forecast.
    latitude: p.lat.toFixed(2), longitude: p.lon.toFixed(2), timezone: 'auto', forecast_days: '7', temperature_unit: units,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day', daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  })
  return `https://api.open-meteo.com/v1/forecast?${q}`
}

export function parseForecast(d: any): Forecast {
  const c = d?.current
  if (typeof c?.temperature_2m !== 'number' || !Array.isArray(d.hourly?.time) || !Array.isArray(d.daily?.time)) throw new Error('Open-Meteo sent an answer without a forecast.')
  // Times are local to the place and sort as text; the current hour counts.
  const from = Math.max(0, d.hourly.time.findIndex((t: string) => t >= String(c.time).slice(0, 13)))
  return {
    now: { temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, day: c.is_day !== 0, wind: c.wind_speed_10m, humidity: c.relative_humidity_2m },
    hours: d.hourly.time.slice(from, from + 24).map((t: string, i: number) => ({ time: t.slice(11, 16), temp: d.hourly.temperature_2m[from + i], rain: d.hourly.precipitation_probability?.[from + i] ?? null, code: d.hourly.weather_code[from + i], day: d.hourly.is_day?.[from + i] !== 0 })),
    days: d.daily.time.map((t: string, i: number) => ({ date: t, min: d.daily.temperature_2m_min[i], max: d.daily.temperature_2m_max[i], rain: d.daily.precipitation_probability_max?.[i] ?? null, code: d.daily.weather_code[i] })),
  }
}

const cache = new Map<string, { at: number; f: Forecast }>()
export async function loadForecast(p: Place, units: Units, signal?: AbortSignal): Promise<Forecast> {
  const url = forecastUrl(p, units)
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.f
  const f = parseForecast(await fetchJson(url, 'Open-Meteo', { signal }))
  cache.set(url, { at: Date.now(), f })
  return f
}

export function parsePlaces(d: any): Place[] {
  return (Array.isArray(d?.results) ? d.results : []).filter((r: any) => typeof r.latitude === 'number' && typeof r.longitude === 'number' && r.name)
    .map((r: any) => ({ name: [...new Set([r.name, r.admin1, r.country].filter(Boolean))].join(', '), lat: r.latitude, lon: r.longitude }))
}
export const findPlaces = async (name: string, signal?: AbortSignal) =>
  parsePlaces(await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name, count: '8', language: 'en', format: 'json' })}`, 'Open-Meteo', { signal }))
