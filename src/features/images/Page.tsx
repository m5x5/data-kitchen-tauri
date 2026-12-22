import { useEffect, useMemo, useState } from 'preact/hooks'
import { Image, Images } from 'lucide-preact'
import { Button, ErrorText, Muted, Segmented, Spinner } from '../../ui/kit'
import { useDoc } from '../media/doc'
import { parseImages } from '../media/library'
import { PRIVATE_IMG } from '../media/net'
import { parseTurtle } from '../media/rdf'
import { Cover, FavouritesNote, FullPage, FullTitle, ListPane, OutLink, ServiceNote, StarButton, useLoad } from '../media/ui'
import { categoryOf, loadCategory, type CommonsImage } from './commons'
import { Viewer } from './Viewer'
import ttl from './data/images.ttl?raw'

interface Chosen { title: string; page: string }

function Collection({ title, page }: Chosen) {
  const category = categoryOf(page)
  const first = useLoad(category || null, (signal) => loadCategory(category, null, signal))
  const [rest, setRest] = useState<{ images: CommonsImage[]; next: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const images = [...(first.data?.images ?? []), ...(rest?.images ?? [])]
  const next = rest ? rest.next : first.data?.next ?? null
  const more = async () => {
    if (!next || busy) return
    setBusy(true); setError(null)
    try {
      const r = await loadCategory(category, next)
      setRest((cur) => ({ images: [...(cur?.images ?? []), ...r.images], next: r.next }))
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  // The viewer runs into the next page by itself.
  useEffect(() => { if (open !== null && open >= images.length - 3) void more() }, [open])
  return (
    <section aria-label={title} class="relative flex min-w-0 flex-1 flex-col">
      <div class="min-h-0 flex-1 overflow-y-auto p-5">
        <div class="mb-4 flex flex-wrap items-center gap-2">
          <h2 class="text-[17px] font-semibold">{title}</h2>
          <StarButton fav={{ key: page, group: 'images', type: 'collection', title, subtitle: '', image: images[0]?.thumb ?? '', page }} />
          <span class="flex-1" />
          <OutLink href={page}>Wikimedia Commons</OutLink>
        </div>
        {!category && <ErrorText>This entry is not a Commons category.</ErrorText>}
        {first.loading && <p aria-live="polite" data-busy class="flex items-center gap-2 text-muted"><Spinner />Loading from Wikimedia Commons…</p>}
        {first.error && <div class="flex flex-col items-start gap-2"><ErrorText>{first.error}</ErrorText><Button size="sm" onClick={first.retry}>Try again</Button></div>}
        {first.data && !images.length && <Muted>This category has no pictures of its own, only subcategories. You can browse them on Wikimedia Commons.</Muted>}
        <ul class="dk-grid grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
          {images.map((img, i) => (
            <li key={img.page}>
              <button type="button" title={`${img.title}\n${img.artist} · ${img.license}`} class="group block w-full rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" onClick={() => setOpen(i)}>
                <img src={img.thumb} alt={img.title} loading="lazy" decoding="async" {...PRIVATE_IMG} width={img.thumbWidth} height={img.thumbHeight} class="aspect-square h-auto w-full rounded-lg border border-border bg-chrome object-cover group-hover:border-accent" />
                <span class="mt-1 block truncate text-sm">{img.title}</span>
                <span class="block truncate text-xs text-muted">{img.license}</span>
              </button>
            </li>
          ))}
        </ul>
        {error && <div class="mt-3"><ErrorText>{error}</ErrorText></div>}
        {next && images.length > 0 && <Button class="mx-auto mt-5 flex" disabled={busy} onClick={more}>{busy && <Spinner />}Show more</Button>}
      </div>
      {open !== null && images[open] && <Viewer images={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </section>
  )
}

export default function ImagesPage() {
  const libs = useMemo(() => parseImages(parseTurtle, ttl), [])
  const doc = useDoc()
  const [view, setView] = useState(libs[0]?.id ?? 'favourites')
  const [topic, setTopic] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const lib = libs.find((l) => l.id === view)
  const t = lib?.topics.find((x) => x.id === topic) ?? lib?.topics[0]
  const favs = (doc?.favourites ?? []).filter((f) => f.group === 'images' && f.page)
  return (
    <FullPage
      id="dk-images"
      header={<>
        <FullTitle icon={<Images size={18} />}>Images</FullTitle>
        <Segmented value={view} options={[...libs.map((l) => ({ value: l.id, label: l.label })), { value: 'favourites', label: 'Favourites' }]} onChange={(v) => { setView(v); setTopic(null); setChosen(null) }} />
        <ServiceNote class="ml-auto">From Wikimedia Commons, without cookies or login</ServiceNote>
      </>}
    >
      <div class="flex min-h-0 flex-1 overflow-x-auto">
        {lib
          ? <>
            <ListPane label="Topics" class="dk-topics w-50 shrink-0" rows={lib.topics.map((x) => ({ id: x.id, label: x.label, count: x.collections.length }))} selected={t?.id} onSelect={(id) => { setTopic(id); setChosen(null) }} />
            <ListPane label="Collections" class="dk-collections w-56 shrink-0" rows={(t?.collections ?? []).map((c) => ({ id: c.page, label: c.title }))} selected={chosen?.page} onSelect={(p) => setChosen({ page: p, title: t!.collections.find((c) => c.page === p)!.title })} />
          </>
          : <ListPane label="Favourites" class="w-70 shrink-0" loading={!doc} rows={favs.map((f) => ({ id: f.page!, label: f.title, image: f.image }))} selected={chosen?.page} onSelect={(p) => setChosen({ page: p, title: favs.find((f) => f.page === p)!.title })} empty="Nothing yet. The star next to a collection adds it here." footer={<div class="p-2 pt-4"><FavouritesNote /></div>} />}
        {chosen
          ? <Collection key={chosen.page} {...chosen} />
          : <div class="grid flex-1 place-items-center p-6 text-center"><div><Cover size={56} icon={<Image size={24} />} class="mx-auto mb-3" /><Muted>Choose a collection to see its pictures.</Muted></div></div>}
      </div>
    </FullPage>
  )
}
