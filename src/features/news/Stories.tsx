import { useEffect, useState } from 'preact/hooks'
import { Newspaper } from 'lucide-preact'
import { Button, ErrorText, Muted, Spinner, cn } from '../../ui/kit'
import { ago } from '../shared'
import { eachLimited } from '../media/net'
import type { Feed } from '../media/model'
import { Cover } from '../media/ui'
import { loadFeed, mergeStories, type Story } from './feeds'

interface Loaded { key: string; lists: Story[][]; pending: number; failed: { feed: Feed; message: string }[] }

/** Stories of the given feeds; the list grows while slower sites are still answering. */
export function useStories(feeds: Feed[]) {
  const key = feeds.map((f) => f.url).join(' ')
  const [st, set] = useState<Loaded>({ key: '', lists: [], pending: 0, failed: [] })
  const [run, setRun] = useState({ n: 0, force: false })
  useEffect(() => {
    if (!feeds.length) return
    let live = true
    set({ key, lists: [], pending: feeds.length, failed: [] })
    void eachLimited(feeds, 4, async (feed) => {
      if (!live) return
      try {
        const r = await loadFeed(feed, run.force)
        if (live) set((s) => ({ ...s, lists: [...s.lists, r.stories], pending: s.pending - 1 }))
      } catch (e) {
        if (live) set((s) => ({ ...s, pending: s.pending - 1, failed: [...s.failed, { feed, message: (e as Error).message }] }))
      }
    })
    return () => { live = false }
  }, [key, run])
  const cur = st.key === key
  return {
    stories: cur ? mergeStories(st.lists, feeds.length > 1 ? 15 : 200) : [],
    pending: cur ? st.pending : feeds.length, failed: cur ? st.failed : [], total: feeds.length,
    reload: () => setRun((r) => ({ n: r.n + 1, force: true })),
  }
}

export function StoryList({ data, selected, onOpen, showSource }: { data: ReturnType<typeof useStories>; selected?: string; onOpen: (s: Story) => void; showSource: boolean }) {
  const { stories, pending, failed, total } = data
  return (
    <>
      {pending > 0 && <p aria-live="polite" data-busy class="flex items-center gap-2 px-4 py-2.5 text-sm text-muted"><Spinner size={13} />{total > 1 ? `Loading feeds, ${total - pending} of ${total}` : 'Loading the feed…'}</p>}
      {!pending && !stories.length && !failed.length && <Muted class="p-4">No stories.</Muted>}
      <ul class="dk-stories divide-y divide-border">
        {stories.map((s) => (
          <li key={s.id}>
            <button
              type="button" aria-current={s.id === selected ? 'true' : undefined} onClick={() => onOpen(s)}
              class={cn('dk-story flex w-full gap-3 px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring', s.id === selected ? 'bg-accent-soft' : 'hover:bg-hover')}
            >
              <span class="min-w-0 flex-1">
                <span class="block text-xs text-muted">{[showSource ? s.source : '', s.date ? ago(s.date) : ''].filter(Boolean).join(' · ')}</span>
                <span class="mt-0.5 line-clamp-3 text-[14px]/[1.35] font-medium">{s.title}</span>
                {s.summary && s.summary !== s.title && <span class="mt-1 line-clamp-2 text-sm text-muted">{s.summary}</span>}
              </span>
              {s.image && <Cover src={s.image} size={64} icon={<Newspaper size={18} />} />}
            </button>
          </li>
        ))}
      </ul>
      {!pending && failed.length > 0 && (
        <div class="flex flex-col items-start gap-1.5 border-t border-border p-4">
          {failed.map((f) => <ErrorText key={f.feed.id}><span><b class="font-medium">{f.feed.title}:</b> {f.message}</span></ErrorText>)}
          <Button size="sm" onClick={data.reload}>Try again</Button>
        </div>
      )}
    </>
  )
}
