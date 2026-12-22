/** The libraries' Turtle files (open-media-player, Data Kitchen; MIT) as plain objects. */
import { Doc, NS, type ParseTurtle } from './rdf'
import { safeHttpUrl } from './net'
import type { Track } from './types'

const BASE = 'https://data-kitchen.invalid/library/'

export interface Genre { id: string; label: string }
/** An artist, speaker or collection, with the archive.org page that lists its items. */
export interface Agent { id: string; name: string; page: string; genre: string }
export interface MediaLibrary { genres: Genre[]; agents: Agent[] }

export function parseLibrary(parse: ParseTurtle, genresTtl: string, agentsTtl: string): MediaLibrary {
  const g = new Doc(parse(genresTtl, BASE + 'genres.ttl'))
  const a = new Doc(parse(agentsTtl, BASE + 'agents.ttl'))
  const genres = g.ofType(NS.skos + 'Concept').map((id) => ({ id, label: g.one(id, NS.skos + 'prefLabel') || id.split('#').pop()! }))
  const agents: Agent[] = []
  const seen = new Set<string>()
  for (const t of a.triples) {
    if (t.p !== NS.dcat + 'landingPage' || seen.has(t.s)) continue
    seen.add(t.s)
    const name = a.one(t.s, NS.foaf + 'name') || a.one(t.s, NS.schema + 'name')
    const page = safeHttpUrl(t.o)
    if (name && page) agents.push({ id: t.s, name, page, genre: a.one(t.s, NS.mo + 'genre') || a.one(t.s, NS.schema + 'genre') })
  }
  agents.sort((x, y) => x.name.localeCompare(y.name))
  const used = new Set(agents.map((x) => x.genre))
  return { genres: genres.filter((x) => used.has(x.id)), agents }
}

export interface PlaylistInfo { id: string; title: string; description: string; count: number }

/** Titles of all playlists. `files`: path ("playlists/Tycho.ttl") → Turtle. */
export function parsePlaylists(parse: ParseTurtle, files: Record<string, string>): PlaylistInfo[] {
  return Object.entries(files).map(([path, ttl]) => {
    const d = new Doc(parse(ttl, BASE + path))
    const s = BASE + path
    return { id: path, title: d.one(s, NS.dct + 'title') || path, description: d.one(s, NS.dct + 'description'), count: d.all(s, NS.schema + 'itemListElement').length }
  }).sort((a, b) => a.title.localeCompare(b.title))
}

/** The playable tracks of one playlist; its entries point into the release files. */
export function playlistTracks(parse: ParseTurtle, path: string, playlists: Record<string, string>, releases: Record<string, string>, agentsTtl: string): Track[] {
  const d = new Doc(parse(playlists[path], BASE + path))
  const entries = d.all(BASE + path, NS.schema + 'itemListElement')
    .map((e) => ({ pos: Number(d.one(e, NS.schema + 'position')) || 0, item: d.one(e, NS.schema + 'item') }))
    .filter((e) => e.item)
    .sort((a, b) => a.pos - b.pos)
  // Artists are names or point into the artist list. Some of the original's entries are missing there; then only the album is shown.
  const agents = new Doc(parse(agentsTtl, BASE + 'agents.ttl'))
  const makers = (r: Doc, s: string) => r.all(s, NS.foaf + 'maker').map((v) => (/^(urn:|https?:)/.test(v) ? agents.one(v, NS.foaf + 'name') : v)).filter(Boolean).join(', ')
  // Most entries point into a release file; a few playlists carry their tracks themselves.
  const docs = new Map<string, Doc | null>([[path, d]])
  const out: Track[] = []
  for (const { item } of entries) {
    const file = item.split('#')[0].slice(BASE.length)
    if (!docs.has(file)) docs.set(file, releases[file] ? new Doc(parse(releases[file], BASE + file)) : null)
    const r = docs.get(file)
    const url = r ? safeHttpUrl(r.one(item, NS.mo + 'item')) : ''
    if (!r || !url) continue
    const rel = r.one(item, NS.dct + 'isPartOf') || BASE + file + '#it'
    const page = safeHttpUrl(r.one(rel, NS.dcat + 'landingPage'))
    const id = r.one(rel, NS.dct + 'identifier')
    out.push({
      key: url, url, kind: 'audio',
      title: r.one(item, NS.dct + 'title') || 'Untitled',
      artist: makers(r, item) || makers(r, rel),
      album: r.one(rel, NS.dct + 'title'),
      page, image: id ? archiveImage(id) : '',
      duration: Number(r.one(item, NS.mo + 'duration')) || undefined,
    })
  }
  return out
}

export const archiveImage = (id: string) => `https://archive.org/services/img/${encodeURIComponent(id)}`

export interface ImageCollection { id: string; title: string; page: string }
export interface ImageTopic { id: string; label: string; collections: ImageCollection[] }
export interface ImageLibrary { id: string; label: string; topics: ImageTopic[] }

/** Library → topic → collection (a Wikimedia Commons category). */
export function parseImages(parse: ParseTurtle, ttl: string): ImageLibrary[] {
  const base = BASE + 'images.ttl'
  const d = new Doc(parse(ttl, base))
  const label = (s: string) => d.one(s, NS.skos + 'prefLabel').replace(/^Images - /, '') || s.split('#').pop()!
  const collections = new Map<string, ImageCollection[]>()
  for (const t of d.triples) {
    if (t.p !== NS.dcat + 'theme') continue
    const page = safeHttpUrl(d.one(t.s, NS.dcat + 'landingPage'))
    if (!page) continue
    const l = collections.get(t.o) ?? []
    l.push({ id: t.s, title: d.one(t.s, NS.dct + 'title') || page, page })
    collections.set(t.o, l)
  }
  return d.subjects(NS.skos + 'topConceptOf', base + '#Images').map((lib) => ({
    id: lib, label: label(lib),
    topics: d.subjects(NS.skos + 'broader', lib)
      .map((id) => ({ id, label: label(id), collections: collections.get(id) ?? [] }))
      .filter((t) => t.collections.length),
  }))
}
