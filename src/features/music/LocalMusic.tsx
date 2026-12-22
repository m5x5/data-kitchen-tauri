import { useEffect, useMemo, useState } from 'preact/hooks'
import { FolderPlus, ListPlus, Music2, Play, RefreshCw, Trash2 } from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { store } from '../../store'
import { Button, ErrorText, IconButton, Muted, Spinner } from '../../ui/kit'
import { filterAlbums, groupAlbums, type MusicFolder } from '../media/local'
import { player } from '../media/player'
import { Cover, ListPane, SearchBox, TrackList } from '../media/ui'

/** Music from folders the user picked. The files stay where they are and are only read. */
export function LocalMusic() {
  const [folders, setFolders] = useState<MusicFolder[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<string | null>(null)

  useEffect(() => {
    if (!inTauri) { setFolders([]); setError('Local music needs the desktop app.'); return }
    backend.invoke<MusicFolder[]>('music_folders').then(setFolders, (e) => { setFolders([]); setError(String(e)) })
    let off: (() => void) | undefined
    let gone = false
    void backend.on<{ done: number; total: number }>('music-scan', setProgress).then((f) => { if (gone) f(); else off = f })
    return () => { gone = true; off?.() }
  }, [])

  const run = async (cmd: string, args?: Record<string, unknown>) => {
    setBusy(true); setError(null); setProgress(null)
    try {
      const f = await backend.invoke<MusicFolder | null>(cmd, args)
      if (f) {
        setFolders((l) => [...(l ?? []).filter((x) => x.id !== f.id), f])
        store.toast(f.tracks.length ? 'success' : 'info', f.tracks.length ? `${f.tracks.length} audio files found` : 'No audio files in this folder')
      }
    } catch (e) {
      setError(String(e))
    }
    setBusy(false); setProgress(null)
  }
  const remove = async (id: string) => {
    try {
      await backend.invoke('music_remove_folder', { id })
      setFolders((l) => (l ?? []).filter((x) => x.id !== id))
    } catch (e) { setError(String(e)) }
  }

  const albums = useMemo(() => groupAlbums(folders ?? []), [folders])
  const shown = useMemo(() => filterAlbums(albums, filter), [albums, filter])
  const album = albums.find((a) => a.id === sel)
  const unreadable = (folders ?? []).reduce((n, f) => n + f.tracks.filter((t) => t.error).length, 0)

  return (
    <div class="flex min-h-0 flex-1">
      <div class="flex w-90 shrink-0 flex-col border-r border-border">
        <div class="flex flex-col gap-2 border-b border-border p-3">
          <div class="flex items-center gap-2">
            <Button class="dk-import" variant={folders?.length ? 'default' : 'primary'} disabled={busy || !inTauri} onClick={() => run('music_pick_folder')}>{busy ? <Spinner /> : <FolderPlus size={14} />}Import a folder…</Button>
            {busy && <span aria-live="polite" data-busy class="text-sm text-muted tabular-nums">{progress ? `${progress.done} of ${progress.total}` : 'Waiting for the folder…'}</span>}
          </div>
          {error && <ErrorText>{error}</ErrorText>}
          {(folders ?? []).map((f) => (
            <div key={f.id} class="flex items-center gap-1 text-sm">
              <span class="min-w-0 flex-1 truncate text-muted" title={f.path}>{f.path.split('/').pop()} · {f.tracks.length} files{f.truncated ? ' (first 50,000)' : ''}</span>
              <IconButton label={`Read ${f.path} again`} title="Read the folder again" size="icon-sm" disabled={busy} onClick={() => run('music_rescan_folder', { id: f.id })}><RefreshCw size={13} /></IconButton>
              <IconButton label={`Remove ${f.path} from the list`} title="Remove from the list (the files stay)" size="icon-sm" variant="danger" disabled={busy} onClick={() => remove(f.id)}><Trash2 size={13} /></IconButton>
            </div>
          ))}
          {unreadable > 0 && <p class="text-xs text-muted">{unreadable} files have tags that could not be read; they are listed by file name.</p>}
          {albums.length > 0 && <SearchBox live placeholder="Filter albums and tracks" value={filter} onSubmit={setFilter} />}
        </div>
        <ListPane
          label="Albums" class="dk-albums flex-1 border-r-0" rows={shown.map((a) => ({ id: a.id, label: a.title, sub: a.artist, image: a.image, count: a.tracks.length }))} selected={sel} onSelect={setSel} loading={!folders}
          empty={filter ? 'No album or track matches.' : 'Import a folder to play your own music here. The files stay where they are; the app only reads them.'}
        />
      </div>
      <section aria-label="Album" class="min-w-0 flex-1 overflow-y-auto p-5">
        {!album && <Muted>{albums.length ? 'Choose an album.' : 'The app can play files only from folders you pick here.'}</Muted>}
        {album && <>
          <div class="flex gap-4">
            <Cover src={album.image} size={104} class="rounded-lg" icon={<Music2 size={28} />} />
            <div class="min-w-0">
              <h2 class="text-[17px]/[1.3] font-semibold">{album.title}</h2>
              <p class="mt-0.5 text-muted">{album.artist}</p>
              <div class="mt-3 flex gap-1.5">
                <Button variant="primary" onClick={() => player.playAll(album.tracks)}><Play size={14} fill="currentColor" />Play all</Button>
                <Button onClick={() => { const n = player.enqueue(album.tracks); store.toast('info', n ? `${n} tracks added to the queue` : 'Already in the queue', 2500) }}><ListPlus size={14} />Add to queue</Button>
              </div>
            </div>
          </div>
          <div class="mt-4"><TrackList tracks={album.tracks} group="music" /></div>
        </>}
      </section>
    </div>
  )
}
