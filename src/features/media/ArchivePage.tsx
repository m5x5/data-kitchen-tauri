/**
 * Browse and search the Internet Archive: genre → artist or collection → item → tracks.
 * Used by Music, Movies and Spoken word with their own Turtle library.
 */
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { Clapperboard, ListPlus, Music2, Play } from 'lucide-preact'
import { store } from '../../store'
import { Badge, Button, ErrorText, Muted, Segmented, Spinner } from '../../ui/kit'
import { ARCHIVE, buildArchiveQuery, freeTextQuery, loadItem, plainText, searchItems, type ArchiveItem } from './archive'
import { useDoc } from './doc'
import { archiveImage, parseLibrary } from './library'
import type { Favourite, FavouriteGroup } from './model'
import { player } from './player'
import { parseTurtle } from './rdf'
import { Cover, FavouritesNote, FullPage, FullTitle, ListPane, OutLink, SearchBox, ServiceNote, StarButton, TrackList, useLoad } from './ui'
import type { MediaKind } from './types'
import { VideoStage } from './VideoStage'

export interface ArchivePageProps {
  group: Exclude<FavouriteGroup, 'images'>
  kind: MediaKind
  title: string
  icon: ComponentChildren
  /** Column headings: genre, artist, item. */
  labels: [string, string, string]
  /** Restricts the free-text search. */
  searchScope: string
  searchHint: string
  genres: string
  agents: string
  /** More views next to Browse and Favourites. */
  extra?: { id: string; label: string; render: () => ComponentChildren }[]
}

/** An item's cover, facts and tracks. */
export function ItemPanel({ id, kind, group }: { id: string | null; kind: MediaKind; group: Exclude<FavouriteGroup, 'images'> }) {
  const { data, error, loading, retry } = useLoad(id, (signal) => loadItem(id!, kind, signal))
  const about = useMemo(() => plainText(data?.description ?? ''), [data])
  const [more, setMore] = useState(false)
  useEffect(() => setMore(false), [id])
  const noun = kind === 'video' ? 'film' : 'track'
  return (
    <section aria-label="Details" class="dk-item flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      {kind === 'video' && <VideoStage />}
      {!id && <Muted class="p-5">{kind === 'video' ? 'Choose a film to see its details and play it.' : 'Choose an album or a recording to see its tracks.'}</Muted>}
      {loading && <p aria-live="polite" data-busy class="flex items-center gap-2 p-5 text-muted"><Spinner />Loading from the {ARCHIVE}…</p>}
      {error && <div class="flex flex-col items-start gap-2 p-5"><ErrorText>{error}</ErrorText><Button size="sm" onClick={retry}>Try again</Button></div>}
      {data && (
        <div class="p-5">
          <div class="flex gap-4">
            <Cover src={archiveImage(data.id)} size={104} class="rounded-lg" icon={kind === 'video' ? <Clapperboard size={28} /> : <Music2 size={28} />} />
            <div class="min-w-0 flex-1">
              <h2 class="text-[17px]/[1.3] font-semibold [overflow-wrap:anywhere] select-text">{data.title}</h2>
              {data.creator && <p class="mt-0.5 text-muted select-text">{data.creator}</p>}
              <div class="mt-1.5 flex flex-wrap items-center gap-2">{data.rights && <Badge>{data.rights}</Badge>}<OutLink href={`https://archive.org/details/${encodeURIComponent(data.id)}`}>archive.org</OutLink></div>
              <div class="mt-3 flex items-center gap-1.5">
                <Button variant="primary" class="dk-play-all" disabled={!data.tracks.length} onClick={() => player.playAll(data.tracks)}><Play size={14} fill="currentColor" />{kind === 'video' ? 'Play' : 'Play all'}</Button>
                <Button disabled={!data.tracks.length} onClick={() => { const n = player.enqueue(data.tracks); store.toast('info', n ? `${n} ${noun}${n > 1 ? 's' : ''} added to the queue` : 'Already in the queue', 2500) }}><ListPlus size={14} />Add to queue</Button>
                <StarButton fav={{ key: `https://archive.org/details/${data.id}`, group, type: 'item', title: data.title, subtitle: data.creator, image: archiveImage(data.id), itemId: data.id }} />
              </div>
            </div>
          </div>
          {about && (
            <div class="mt-4 max-w-160 text-base/[1.55] text-muted select-text">
              <p class={more ? undefined : 'line-clamp-3'}>{about}</p>
              {about.length > 240 && <Button variant="ghost" size="sm" class="-ml-2 text-accent!" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show more'}</Button>}
            </div>
          )}
          <div class="mt-4">
            {data.tracks.length
              ? <TrackList tracks={data.tracks} group={group} />
              : <Muted>{data.restricted ? `The ${ARCHIVE} restricts this item, so it cannot be played here.` : `This item has no ${kind === 'video' ? 'video' : 'audio'} files the player can use.`}</Muted>}
          </div>
        </div>
      )}
    </section>
  )
}

/** Search results (a collection or free text), 100 at a time. */
function useItems(query: string | null, kind: MediaKind) {
  const first = useLoad(query && `${kind}|${query}`, (signal) => searchItems(query!, kind, 1, signal))
  const [rest, setRest] = useState<{ query: string | null; items: ArchiveItem[]; page: number; rows: number; busy: boolean; error: string | null }>({ query: null, items: [], page: 1, rows: 0, busy: false, error: null })
  const r = rest.query === query ? rest : { query, items: [], page: 1, rows: 0, busy: false, error: null }
  const total = first.data?.total ?? 0
  const loaded = (first.data?.rows ?? 0) + r.rows
  const more = async () => {
    setRest({ ...r, busy: true, error: null })
    try {
      const n = await searchItems(query!, kind, r.page + 1)
      setRest((cur) => (cur.query === query ? { query, items: [...r.items, ...n.items], page: r.page + 1, rows: r.rows + n.rows, busy: false, error: null } : cur))
    } catch (e) {
      setRest((cur) => (cur.query === query ? { ...r, busy: false, error: (e as Error).message } : cur))
    }
  }
  const seen = new Set<string>()
  const items = [...(first.data?.items ?? []), ...r.items].filter((i) => !seen.has(i.id) && seen.add(i.id))
  return { items, total, loading: first.loading, error: first.error, retry: first.retry, hasMore: !!first.data && loaded < total && loaded < 10_000, more, busy: r.busy, moreError: r.error }
}

function ItemsPane(props: { label: string; query: string | null; kind: MediaKind; selected: string | null; onSelect: (id: string) => void; empty: string }) {
  const x = useItems(props.query, props.kind)
  return (
    <ListPane
      label={props.query && !x.loading && !x.error ? `${props.label} (${x.total.toLocaleString('en')})` : props.label} class="dk-items w-80 shrink-0"
      rows={x.items.map((i) => ({ id: i.id, label: i.title, sub: [i.creator, i.rights].filter(Boolean).join(' · '), image: archiveImage(i.id) }))}
      selected={props.selected} onSelect={props.onSelect} loading={x.loading} error={x.error} onRetry={x.retry}
      empty={props.query ? `The ${ARCHIVE} found nothing.` : props.empty}
      footer={<>{x.moreError && <ErrorText>{x.moreError}</ErrorText>}{x.hasMore && <Button class="mt-1.5 w-full justify-center" disabled={x.busy} onClick={x.more}>{x.busy ? <Spinner /> : null}Show more</Button>}</>}
    />
  )
}

function Favourites({ group, kind }: { group: Exclude<FavouriteGroup, 'images'>; kind: MediaKind }) {
  const doc = useDoc()
  const mine = (doc?.favourites ?? []).filter((f) => f.group === group)
  const items = mine.filter((f): f is Favourite & { itemId: string } => f.type === 'item' && !!f.itemId)
  const tracks = mine.flatMap((f) => (f.track ? [f.track] : []))
  const [sel, setSel] = useState<string | null>(null)
  const TRACKS = '#tracks'
  const rows = [
    ...(tracks.length ? [{ id: TRACKS, label: kind === 'video' ? 'Single films' : 'Single tracks', count: tracks.length }] : []),
    ...items.map((f) => ({ id: f.itemId, label: f.title, sub: f.subtitle, image: f.image })),
  ]
  const cur = rows.some((r) => r.id === sel) ? sel : null
  return (
    <div class="flex min-h-0 flex-1">
      <ListPane label="Favourites" class="w-80 shrink-0" rows={rows} selected={cur} onSelect={setSel} loading={!doc} empty="Nothing yet. The star next to a title adds it here." footer={<div class="p-2 pt-4"><FavouritesNote /></div>} />
      {cur === TRACKS ? <section class="min-w-0 flex-1 overflow-y-auto">{kind === 'video' && <VideoStage />}<div class="p-5"><TrackList tracks={tracks} group={group} showAlbum /></div></section> : <ItemPanel id={cur} kind={kind} group={group} />}
    </div>
  )
}

export function ArchivePage(props: ArchivePageProps) {
  const lib = useMemo(() => parseLibrary(parseTurtle, props.genres, props.agents), [])
  const [view, setView] = useState('browse')
  const [genre, setGenre] = useState<string | null>(lib.genres[0]?.id ?? null)
  const [agent, setAgent] = useState<string | null>(null)
  const [item, setItem] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const agents = lib.agents.filter((a) => a.genre === genre)
  const page = lib.agents.find((a) => a.id === agent)?.page
  const query = search ? freeTextQuery(search, props.searchScope) : page ? buildArchiveQuery(page) : null
  const runSearch = (t: string) => { setSearch(t.trim()); setItem(null); if (t.trim()) setView('browse') }
  const extra = props.extra?.find((e) => e.id === view)
  const [genreLabel, agentLabel, itemLabel] = props.labels
  return (
    <FullPage
      id={`dk-${props.group}`}
      header={<>
        <FullTitle icon={props.icon}>{props.title}</FullTitle>
        <Segmented value={view} options={[{ value: 'browse', label: 'Browse' }, ...(props.extra ?? []).map((e) => ({ value: e.id, label: e.label })), { value: 'favourites', label: 'Favourites' }]} onChange={setView} />
        <SearchBox class="w-70" placeholder={props.searchHint} value={search} onSubmit={runSearch} />
        <ServiceNote class="ml-auto">{view === 'local' ? 'Files on this Mac; nothing is sent' : `From the ${ARCHIVE} (archive.org), without cookies or login`}</ServiceNote>
      </>}
    >
      {view === 'browse' && (
        <div class="flex min-h-0 flex-1 overflow-x-auto">
          {!search && <>
            <ListPane label={genreLabel} class="dk-genres w-42 shrink-0" rows={lib.genres.map((g) => ({ id: g.id, label: g.label }))} selected={genre} onSelect={(id) => { setGenre(id); setAgent(null); setItem(null) }} />
            <ListPane label={agentLabel} class="dk-agents w-56 shrink-0" rows={agents.map((a) => ({ id: a.id, label: a.name }))} selected={agent} onSelect={(id) => { setAgent(id); setItem(null) }} />
          </>}
          <ItemsPane label={search ? `Results for “${search}”` : itemLabel} query={query} kind={props.kind} selected={item} onSelect={setItem} empty={`Choose from “${agentLabel}”, or search.`} />
          <ItemPanel id={item} kind={props.kind} group={props.group} />
        </div>
      )}
      {view === 'favourites' && <Favourites group={props.group} kind={props.kind} />}
      {extra?.render()}
    </FullPage>
  )
}
