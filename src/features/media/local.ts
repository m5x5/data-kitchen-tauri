/** Music folders on this Mac: albums from the tags the Rust side read (src-tauri/src/music.rs). */
import type { Track } from './types'

export interface LocalTrack {
  path: string
  title: string | null
  artist: string | null
  albumArtist: string | null
  album: string | null
  trackNo: number | null
  discNo: number | null
  genre: string | null
  durationSec: number | null
  hasPicture: boolean
  error: string | null
}
export interface MusicFolder { id: string; path: string; tracks: LocalTrack[]; truncated: boolean }
export interface LocalAlbum { id: string; title: string; artist: string; image: string; tracks: Track[] }

const NO_ALBUM = 'No album'
const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')
export const fileUrl = (folder: string, path: string) => `dkmusic://localhost/${folder}/file/${enc(path)}`
export const coverUrl = (folder: string, path: string) => `dkmusic://localhost/${folder}/cover/${enc(path)}`

const fileName = (p: string) => p.split('/').pop()!.replace(/\.[^.]+$/, '')

/**
 * Albums by album artist and title. Without an album artist, tracks of one album in one folder stay
 * together even if their artists differ (a compilation). Files without an album tag go by folder.
 */
export function groupAlbums(folders: MusicFolder[]): LocalAlbum[] {
  const groups = new Map<string, { title: string; tracks: { f: MusicFolder; t: LocalTrack }[] }>()
  for (const f of folders) {
    for (const t of f.tracks) {
      const dir = t.path.includes('/') ? t.path.slice(0, t.path.lastIndexOf('/')) : ''
      const title = t.album ?? (dir.split('/').pop() || NO_ALBUM)
      const key = JSON.stringify([title.toLowerCase(), t.albumArtist ? t.albumArtist.toLowerCase() : [f.id, dir]])
      const g = groups.get(key) ?? { title, tracks: [] }
      g.tracks.push({ f, t })
      groups.set(key, g)
    }
  }
  const albums = [...groups].map(([id, g]) => {
    g.tracks.sort((a, b) => (a.t.discNo ?? 1) - (b.t.discNo ?? 1) || (a.t.trackNo ?? 9999) - (b.t.trackNo ?? 9999) || a.t.path.localeCompare(b.t.path, undefined, { numeric: true }))
    const artists = new Set(g.tracks.map((x) => x.t.albumArtist ?? x.t.artist ?? ''))
    const artist = artists.size === 1 ? [...artists][0] : 'Various artists'
    const pic = g.tracks.find((x) => x.t.hasPicture)
    const image = pic ? coverUrl(pic.f.id, pic.t.path) : ''
    return {
      id, title: g.title, artist: artist || 'Unknown artist', image,
      tracks: g.tracks.map(({ f, t }): Track => ({
        key: fileUrl(f.id, t.path), url: fileUrl(f.id, t.path), kind: 'audio',
        title: t.title ?? fileName(t.path), artist: t.artist ?? t.albumArtist ?? '', album: g.title, image,
        duration: t.durationSec ?? undefined,
      })),
    }
  })
  return albums.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title))
}

export function filterAlbums(albums: LocalAlbum[], text: string): LocalAlbum[] {
  const q = text.trim().toLowerCase()
  if (!q) return albums
  return albums.filter((a) => [a.title, a.artist, ...a.tracks.map((t) => `${t.title} ${t.artist}`)].some((s) => s.toLowerCase().includes(q)))
}
