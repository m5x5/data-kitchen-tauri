/** Shape of the media document, and its repair when the file is old or edited by hand. */
import { safeHttpUrl } from './net'
import type { Track } from './types'

export type FavouriteGroup = 'music' | 'movies' | 'spoken-word' | 'images'

/** A starred track, archive item or image collection. */
export interface Favourite {
  key: string
  group: FavouriteGroup
  type: 'track' | 'item' | 'collection'
  title: string
  subtitle: string
  image: string
  added: number
  /** type "track": what to play. */
  track?: Track
  /** type "item": the archive.org identifier. */
  itemId?: string
  /** type "collection": the Commons category. */
  page?: string
}

export interface Feed { id: string; title: string; url: string; topic: string }
export interface FeedList { topics: { id: string; label: string }[]; feeds: Feed[] }
export interface Place { name: string; lat: number; lon: number }
export interface CalendarSource { url: string; label: string }
export interface SearchEngine { id: string; label: string; template: string }

export interface MediaDoc {
  version: 1
  favourites: Favourite[]
  /** null: the original list, until the user changes something. */
  feeds: FeedList | null
  weather: { place: Place | null; units: 'celsius' | 'fahrenheit' }
  /** IANA time zones shown besides local time and UTC. */
  clocks: string[]
  calendars: CalendarSource[] | null
  engines: SearchEngine[] | null
  volume: number
}

const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {})
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const PLAYABLE = /^(https:\/\/archive\.org\/download\/|dkmusic:\/\/localhost\/)/

function normTrack(v: unknown): Track | undefined {
  const t = obj(v)
  if (!PLAYABLE.test(str(t.url))) return undefined
  return {
    key: t.url, url: t.url, kind: t.kind === 'video' ? 'video' : 'audio', title: str(t.title) || 'Untitled',
    artist: str(t.artist), album: str(t.album), page: safeHttpUrl(str(t.page)), image: str(t.image),
    duration: typeof t.duration === 'number' ? t.duration : undefined, rights: str(t.rights),
  }
}

function normFavourite(v: unknown): Favourite | null {
  const f = obj(v)
  if (!['music', 'movies', 'spoken-word', 'images'].includes(f.group) || !str(f.key)) return null
  const base = { key: f.key, group: f.group, title: str(f.title) || f.key, subtitle: str(f.subtitle), image: str(f.image), added: Number(f.added) || 0 }
  if (f.type === 'track') {
    const track = normTrack(f.track)
    return track ? { ...base, type: 'track', track } : null
  }
  if (f.type === 'item' && str(f.itemId)) return { ...base, type: 'item', itemId: f.itemId }
  if (f.type === 'collection' && safeHttpUrl(str(f.page))) return { ...base, type: 'collection', page: safeHttpUrl(f.page) }
  return null
}

export function normFeeds(v: unknown): FeedList | null {
  if (!v || typeof v !== 'object') return null
  const topics = arr(obj(v).topics).map(obj).filter((t) => str(t.id) && str(t.label)).map((t) => ({ id: t.id as string, label: t.label as string }))
  const ids = new Set(topics.map((t) => t.id))
  const feeds = arr(obj(v).feeds).map(obj)
    .filter((f) => str(f.id) && safeHttpUrl(str(f.url)) && ids.has(f.topic))
    .map((f) => ({ id: f.id as string, title: str(f.title) || f.url, url: safeHttpUrl(f.url), topic: f.topic as string }))
  return topics.length ? { topics, feeds } : null
}

export function validTemplate(t: string): boolean {
  return t.includes('{query}') && t.startsWith('https://') && !!safeHttpUrl(t.replace('{query}', 'x')) && !new URL(t.replace('{query}', 'x')).username
}

export function validZone(z: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true } catch { return false }
}

export function normalizeDoc(raw: unknown): MediaDoc {
  const r = obj(raw)
  const w = obj(r.weather)
  const p = obj(w.place)
  const okPlace = str(p.name) && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
  const seen = new Set<string>()
  return {
    version: 1,
    favourites: arr(r.favourites).map(normFavourite).filter((f): f is Favourite => !!f && !seen.has(f.key) && !!seen.add(f.key)),
    feeds: normFeeds(r.feeds),
    weather: { place: okPlace ? { name: p.name, lat: p.lat, lon: p.lon } : null, units: w.units === 'fahrenheit' ? 'fahrenheit' : 'celsius' },
    clocks: arr(r.clocks).filter((z) => typeof z === 'string' && validZone(z)),
    calendars: Array.isArray(r.calendars) ? r.calendars.map(obj).filter((c) => safeHttpUrl(str(c.url))).map((c) => ({ url: safeHttpUrl(c.url), label: str(c.label) || c.url })) : null,
    engines: Array.isArray(r.engines) ? r.engines.map(obj).filter((e) => str(e.id) && validTemplate(str(e.template))).map((e) => ({ id: e.id, label: str(e.label) || e.id, template: e.template })) : null,
    volume: typeof r.volume === 'number' && r.volume >= 0 && r.volume <= 1 ? r.volume : 1,
  }
}

export function toggleFavourite(list: Favourite[], f: Omit<Favourite, 'added'>, now = Date.now()): Favourite[] {
  return list.some((x) => x.key === f.key) ? list.filter((x) => x.key !== f.key) : [{ ...f, added: now }, ...list]
}
