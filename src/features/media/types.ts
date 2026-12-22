export type MediaKind = 'audio' | 'video'

/** Something the player can play. */
export interface Track {
  /** Identity in the queue and in the favourites (the file's address). */
  key: string
  url: string
  kind: MediaKind
  title: string
  artist?: string
  album?: string
  /** The item's page (archive.org); empty for local files. */
  page?: string
  image?: string
  /** Seconds. */
  duration?: number
  rights?: string
}

export function formatTime(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec) || sec < 0) return '–:––'
  const s = Math.floor(sec)
  const h = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}
