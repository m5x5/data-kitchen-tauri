import { useState } from 'preact/hooks'
import { Newspaper, Pencil, RotateCw } from 'lucide-preact'
import { Button, IconButton, Muted } from '../../ui/kit'
import { hostOf } from '../media/net'
import { FullPage, FullTitle, ListPane, ServiceNote } from '../media/ui'
import { FeedEditor } from './FeedEditor'
import type { Story } from './feeds'
import { Reader } from './Reader'
import { StoryList, useStories } from './Stories'
import { useFeeds } from './useFeeds'

const ALL = '#all'

/** Topic → source → stories, with a reader beside the list. */
export default function NewsPage() {
  const { list, edited, save } = useFeeds()
  const [topic, setTopic] = useState<string | null>(null)
  const [source, setSource] = useState<string | null>(null)
  const [story, setStory] = useState<Story | null>(null)
  const [editing, setEditing] = useState(false)
  const t = list?.topics.find((x) => x.id === topic) ?? list?.topics[0]
  const feeds = list?.feeds.filter((f) => f.topic === t?.id) ?? []
  const feed = feeds.find((f) => f.id === source)
  const chosen = source === ALL ? feeds : feed ? [feed] : []
  const stories = useStories(chosen)
  return (
    <FullPage
      id="dk-news"
      header={<>
        <FullTitle icon={<Newspaper size={18} />}>News</FullTitle>
        <Button size="sm" class="dk-edit-feeds" disabled={!list} onClick={() => setEditing(true)}><Pencil size={13} />Edit feeds</Button>
        <ServiceNote class="ml-auto">{feed ? `From ${hostOf(feed.url)}` : 'From the sites in the list'}, asked only when you choose a source</ServiceNote>
      </>}
    >
      <div class="flex min-h-0 flex-1 overflow-x-auto">
        <ListPane label="Topics" class="dk-topics w-36 shrink-0" loading={!list} rows={(list?.topics ?? []).map((x) => ({ id: x.id, label: x.label }))} selected={t?.id} onSelect={(id) => { setTopic(id); setSource(null); setStory(null) }} />
        <ListPane
          label="Sources" class="dk-sources w-52 shrink-0" loading={!list}
          rows={[...(feeds.length > 1 ? [{ id: ALL, label: 'All sources', count: feeds.length }] : []), ...feeds.map((f) => ({ id: f.id, label: f.title, title: f.url }))]}
          selected={source} onSelect={(id) => { setSource(id); setStory(null) }} empty="No feeds in this topic. Add one with “Edit feeds”."
        />
        <section aria-label="Stories" class={story ? 'flex w-85 shrink-0 flex-col border-r border-border' : 'flex min-w-85 flex-1 flex-col'}>
          <h2 class="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-chrome-2 pr-1.5 pl-4 text-xs font-medium text-muted">
            <span class="flex-1 truncate">{source === ALL ? `${t?.label}: all sources` : feed?.title ?? 'Stories'}</span>
            {chosen.length > 0 && <IconButton label="Reload the stories" size="icon-sm" onClick={stories.reload}><RotateCw size={12} /></IconButton>}
          </h2>
          <div class="min-h-0 flex-1 overflow-y-auto">
            {chosen.length ? <StoryList data={stories} selected={story?.id} onOpen={setStory} showSource={source === ALL} /> : <Muted class="p-4">Choose a source to load its stories.</Muted>}
          </div>
        </section>
        {story && <Reader key={story.id} story={story} onClose={() => setStory(null)} />}
      </div>
      {editing && list && <FeedEditor list={list} edited={edited} save={save} topic={t!.id} onClose={() => setEditing(false)} />}
    </FullPage>
  )
}
