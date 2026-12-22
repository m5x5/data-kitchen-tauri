/**
 * Internet Archive (archive.org): search and item files.
 *
 * Adapted from open-media-player 0.3.7, src/ia-player/sources/internet-archive.js
 * (MIT, Copyright (c) 2026 Jeff Zucker; licence text in ../music/data/LICENSE).
 */
import { fetchJson } from './net'
import { archiveImage } from './library'
import type { MediaKind, Track } from './types'

export const ARCHIVE = 'Internet Archive'
export const PAGE_SIZE = 100

export interface ArchiveItem {
  id: string
  title: string
  creator: string
  downloads: number
  rights: string
}

/** Some old MP3 tags were read with swapped bytes ("Walt" became U+5700 U+6100 …): swap them back. */
export function unswap(s: string): string {
  const letters = [...s].filter((c) => c !== ' ')
  if (letters.length < 2 || !letters.every((c) => c.charCodeAt(0) > 0xff && (c.charCodeAt(0) & 0xff) === 0)) return s
  return [...s].map((c) => (c === ' ' ? c : String.fromCharCode(c.charCodeAt(0) >> 8))).join('')
}
const one = (v: unknown): string => unswap(String((Array.isArray(v) ? v[0] : v) ?? '').trim())

/** The search behind an artist's landing page: /details/<collection> or /search?query=…&and[]=… */
export function buildArchiveQuery(page: string): string | null {
  let u: URL
  try { u = new URL(page) } catch { return null }
  if (u.hostname !== 'archive.org' && u.hostname !== 'www.archive.org') return null
  const m = /\/details\/([^/?]+)/.exec(u.pathname)
  if (m) return `collection:${decodeURIComponent(m[1])}`
  if (u.pathname === '/search' || u.pathname === '/search.php') {
    const parts = [u.searchParams.get('query') ?? '', ...u.searchParams.getAll('and[]')].map((x) => x.trim()).filter(Boolean)
    return parts.length ? parts.join(' AND ') : null
  }
  return null
}

/** Free text as a query: the user's words, without Lucene operators that would break the search. */
export function freeTextQuery(text: string, scope: string): string | null {
  const words = text.replace(/[+\-!(){}[\]^"~*?:\\/&|]/g, ' ').split(/\s+/).filter(Boolean).map((w) => (/^(AND|OR|NOT|TO)$/.test(w) ? w.toLowerCase() : w))
  return words.length ? `(${words.join(' AND ')}) AND ${scope}` : null
}

const COPYRIGHT: Record<string, string> = { NOT_IN_COPYRIGHT: 'Public domain', PUBLIC_DOMAIN: 'Public domain', IN_COPYRIGHT: 'In copyright', UNKNOWN: 'Rights unknown' }

/** What the uploader says about the rights; for information, not a clearance. */
export function rightsLabel(src: Record<string, unknown>): string {
  const url = one(src.licenseurl)
  const m = /creativecommons\.org\/(licenses|publicdomain)\/([a-z0-9-]*)(?:\/([0-9.]+))?/i.exec(url)
  if (m) return m[1].toLowerCase() === 'publicdomain' || m[2].toLowerCase() === 'publicdomain' ? 'Public domain' : `CC ${m[2].toUpperCase()}${m[3] ? ' ' + m[3] : ''}`
  const status = one(src['possible-copyright-status'])
  if (COPYRIGHT[status]) return COPYRIGHT[status]
  const rights = one(src.rights)
  if (rights) return rights.length > 70 ? rights.slice(0, 67) + '…' : rights
  return url ? 'Licensed, see archive.org' : ''
}

// Formats <video> can decode; MPEG2, DivX and Cinepak items would be dead ends.
const PLAYABLE_VIDEO = /(h\.?264|mpeg-?4|quicktime)/i

export function parseSearch(json: any, kind: MediaKind): { items: ArchiveItem[]; total: number; rows: number } {
  const docs: any[] = Array.isArray(json?.response?.docs) ? json.response.docs : []
  let items: ArchiveItem[] = []
  for (const d of docs) {
    if (!d?.identifier) continue
    const formats: string[] = Array.isArray(d.format) ? d.format : d.format ? [d.format] : []
    if (kind === 'video' && formats.length && !formats.some((f) => PLAYABLE_VIDEO.test(f))) continue
    items.push({ id: String(d.identifier), title: one(d.title) || String(d.identifier), creator: one(d.creator), downloads: Number(d.downloads) || 0, rights: rightsLabel(d) })
  }
  if (kind === 'video') items = dedupeByTitle(items)
  return { items, total: Number(json?.response?.numFound) || 0, rows: docs.length }
}

/** The same film is often uploaded several times: keep the most downloaded copy. */
export function dedupeByTitle(items: ArchiveItem[]): ArchiveItem[] {
  const best = new Map<string, ArchiveItem>()
  for (const i of items) {
    const key = i.title.toLowerCase().replace(/\s+/g, ' ').trim()
    const cur = best.get(key)
    if (!cur || i.downloads > cur.downloads) best.set(key, i)
  }
  return [...best.values()].sort((a, b) => b.downloads - a.downloads)
}

export async function searchItems(query: string, kind: MediaKind, page = 1, signal?: AbortSignal) {
  const p = new URLSearchParams({ q: query, output: 'json', rows: String(PAGE_SIZE), page: String(page) })
  p.append('sort[]', 'downloads desc')
  for (const f of ['identifier', 'title', 'creator', 'downloads', 'format', 'licenseurl', 'rights', 'possible-copyright-status']) p.append('fl[]', f)
  return parseSearch(await fetchJson(`https://archive.org/advancedsearch.php?${p}`, ARCHIVE, { signal }), kind)
}

// Earlier entries win when an item has several versions of one recording.
const EXTS: Record<MediaKind, string[]> = {
  audio: ['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus'],
  video: ['.mp4', '.m4v', '.mov'],
}

function seconds(v: unknown): number | undefined {
  const s = one(v)
  if (!s) return undefined
  const n = s.split(':').map(Number).reduce((a, x) => a * 60 + x, 0)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export interface ArchiveDetail {
  id: string
  title: string
  creator: string
  description: string
  rights: string
  /** The archive lends or restricts the item: its files cannot be played here. */
  restricted: boolean
  tracks: Track[]
}

export function parseItem(json: any, id: string, kind: MediaKind): ArchiveDetail {
  const md = json?.metadata ?? {}
  const creator = one(md.creator)
  const fallback = /^(various(\s+artists?)?|v\.?a\.?)$/i.test(creator) ? '' : creator
  const title = one(md.title) || id
  const rights = rightsLabel(md)
  const restricted = [md['access-restricted-item'], md['access-restricted'], md.is_dark ?? json?.is_dark].some((x) => String(x) === 'true')
  const page = `https://archive.org/details/${encodeURIComponent(id)}`
  // One entry per recording: derivatives (MP3 of a FLAC) name their original.
  const groups = new Map<string, any[]>()
  for (const f of (Array.isArray(json?.files) ? json.files : []) as any[]) {
    const name = String(f?.name ?? '')
    if (!name || String(f.private) === 'true' || !EXTS[kind].some((e) => name.toLowerCase().endsWith(e))) continue
    const key = f.source === 'derivative' && f.original ? one(f.original) : name
    groups.set(key, [...(groups.get(key) ?? []), f])
  }
  const tracks: Track[] = []
  if (!restricted) {
    for (const files of groups.values()) {
      const f = EXTS[kind].map((e) => files.find((x) => String(x.name).toLowerCase().endsWith(e))).find(Boolean)
      const any = (k: string) => one(f[k]) || one(files.find((x) => x[k])?.[k])
      // Files without a title: the one named like the item is the item itself.
      const stem = String(files.find((x) => x.original)?.original ?? f.name).split('/').pop()!.replace(/\.[^.]+$/, '')
      const url = `https://archive.org/download/${encodeURIComponent(id)}/${String(f.name).split('/').map(encodeURIComponent).join('/')}`
      tracks.push({
        key: url, url, kind,
        title: any('title') || (groups.size === 1 || stem === id ? title : stem.replace(/_/g, ' ')),
        artist: any('artist') || any('creator') || fallback,
        album: title, page, image: archiveImage(id), duration: seconds(any('length')), rights,
      })
    }
  }
  const description = Array.isArray(md.description) ? md.description.join(' ') : String(md.description ?? '')
  return { id, title, creator, description, rights, restricted, tracks }
}

export async function loadItem(id: string, kind: MediaKind, signal?: AbortSignal): Promise<ArchiveDetail> {
  const json = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(id)}`, ARCHIVE, { signal })
  if (!json?.metadata) throw new Error('The Internet Archive no longer has this item.')
  return parseItem(json, id, kind)
}

/** HTML from an untrusted source as plain text (parsed into an inert document). */
export function plainText(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, ' $&'), 'text/html')
  doc.querySelectorAll('script, style, template').forEach((e) => e.remove())
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}
