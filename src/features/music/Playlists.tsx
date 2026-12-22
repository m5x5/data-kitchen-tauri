import { useMemo, useState } from 'preact/hooks'
import { ListPlus, Play } from 'lucide-preact'
import { store } from '../../store'
import { Button, Muted } from '../../ui/kit'
import { parsePlaylists, playlistTracks } from '../media/library'
import { player } from '../media/player'
import { parseTurtle } from '../media/rdf'
import { ListPane, TrackList, useLoad } from '../media/ui'
import agents from './data/agents.ttl?raw'

/** The curated playlists of the original's music library. */
export function Playlists() {
  const files = useLoad('playlists', () => import('./playlist-data'))
  const lists = useMemo(() => (files.data ? parsePlaylists(parseTurtle, files.data.playlists) : []), [files.data])
  const [sel, setSel] = useState<string | null>(null)
  const cur = lists.find((l) => l.id === sel)
  const tracks = useMemo(() => (cur && files.data ? playlistTracks(parseTurtle, cur.id, files.data.playlists, files.data.releases, agents) : []), [cur, files.data])
  return (
    <div class="flex min-h-0 flex-1">
      <ListPane label="Playlists" class="dk-playlists w-80 shrink-0" rows={lists.map((l) => ({ id: l.id, label: l.title, sub: l.description, count: l.count }))} selected={sel} onSelect={setSel} loading={files.loading} error={files.error} onRetry={files.retry} />
      <section aria-label="Tracks" class="min-w-0 flex-1 overflow-y-auto p-5">
        {!cur && <Muted>Choose a playlist. They come with Data Kitchen; the recordings are on the Internet Archive.</Muted>}
        {cur && <>
          <h2 class="text-[17px] font-semibold">{cur.title}</h2>
          {cur.description && <Muted>{cur.description}</Muted>}
          <div class="my-3 flex gap-1.5">
            <Button variant="primary" disabled={!tracks.length} onClick={() => player.playAll(tracks)}><Play size={14} fill="currentColor" />Play all</Button>
            <Button disabled={!tracks.length} onClick={() => { const n = player.enqueue(tracks); store.toast('info', n ? `${n} tracks added to the queue` : 'Already in the queue', 2500) }}><ListPlus size={14} />Add to queue</Button>
          </div>
          {tracks.length ? <TrackList tracks={tracks} group="music" showAlbum /> : <Muted>This playlist has no playable tracks.</Muted>}
        </>}
      </section>
    </div>
  )
}
