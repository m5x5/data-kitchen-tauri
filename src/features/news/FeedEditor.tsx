import { useState } from 'preact/hooks'
import { Plus, Rss, Trash2 } from 'lucide-preact'
import { checkName } from '../../core/check'
import { newId } from '../../core/config'
import { Button, Dialog, ErrorText, IconButton, Input, Muted, Spinner } from '../../ui/kit'
import type { FeedList } from '../media/model'
import { hostOf } from '../media/net'
import { addFeed, addTopic, loadFeed, removeFeed, removeTopic, renameTopic, updateFeed } from './feeds'

const select = 'h-8 rounded-[7px] border border-border bg-input px-2 text-base focus:border-accent focus:outline-none focus:ring-3 focus:ring-ring'
const value = (e: Event) => (e.target as HTMLInputElement).value

/** Add, rename, move and remove feeds and topics. */
export function FeedEditor({ list, edited, save, onClose, topic }: { list: FeedList; edited: boolean; save: (l: FeedList | null) => void; onClose: () => void; topic: string }) {
  const [url, setUrl] = useState('')
  const [to, setTo] = useState(topic)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newTopic, setNewTopic] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)

  const add = async (e: Event) => {
    e.preventDefault()
    setError(null)
    const address = /^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`
    const id = newId('feed')
    const r = addFeed(list, { url: address, title: hostOf(address), topic: to }, id)
    if (typeof r === 'string') return setError(r)
    setBusy(true)
    try {
      // Read it once: the feed gives its own name, and a wrong address shows now.
      const f = await loadFeed({ url: address, title: '' }, true)
      save(updateFeed(r, id, { title: f.title || hostOf(address) }))
      setUrl('')
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const topicOptions = list.topics.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)
  return (
    <Dialog title="Edit feeds" icon={<Rss size={17} />} onClose={onClose} id="dk-feed-editor" class="flex max-h-[76vh] w-170 flex-col">
      <form class="flex items-center gap-2" onSubmit={add}>
        <Input class="flex-1" type="text" aria-label="Address of an RSS or Atom feed" placeholder="Address of an RSS or Atom feed" value={url} onInput={(e) => setUrl(value(e))} />
        <select class={select} aria-label="Topic of the new feed" value={to} onChange={(e) => setTo(value(e))}>{topicOptions}</select>
        <Button type="submit" variant="primary" disabled={busy || !url.trim()}>{busy ? <Spinner /> : <Plus size={14} />}Add</Button>
      </form>
      {error && <div class="mt-2"><ErrorText>{error}</ErrorText></div>}
      <div class="my-3 min-h-0 flex-1 overflow-y-auto rounded-lg border border-border">
        {list.topics.map((t) => {
          const feeds = list.feeds.filter((f) => f.topic === t.id)
          return (
            <section key={t.id} aria-label={t.label}>
              <div class="flex items-center gap-2 border-b border-border bg-chrome-2 px-3 py-1.5">
                <Input class="h-7 flex-1 font-medium" aria-label="Name of the topic" value={t.label} check={checkName} onSave={(v) => save(renameTopic(list, t.id, v))} />
                <IconButton label={`Remove the topic ${t.label}`} title={feeds.length ? 'Only empty topics can be removed' : 'Remove the topic'} size="icon-sm" variant="danger" disabled={feeds.length > 0 || list.topics.length < 2} onClick={() => save(removeTopic(list, t.id))}><Trash2 size={14} /></IconButton>
              </div>
              {feeds.map((f) => (
                <div key={f.id} class="flex items-center gap-2 border-b border-border px-3 py-1.5">
                  <Input class="h-7 w-44" aria-label="Name of the feed" value={f.title} check={checkName} onSave={(v) => save(updateFeed(list, f.id, { title: v }))} />
                  <span class="min-w-0 flex-1 truncate text-sm text-muted" title={f.url}>{f.url}</span>
                  <select class={select} aria-label={`Topic of ${f.title}`} value={f.topic} onChange={(e) => save(updateFeed(list, f.id, { topic: value(e) }))}>{topicOptions}</select>
                  <IconButton label={`Remove ${f.title}`} size="icon-sm" variant="danger" onClick={() => save(removeFeed(list, f.id))}><Trash2 size={14} /></IconButton>
                </div>
              ))}
            </section>
          )
        })}
      </div>
      <div class="flex items-center gap-2">
        <form class="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (newTopic.trim()) { save(addTopic(list, newTopic.trim(), newId('topic'))); setNewTopic('') } }}>
          <Input class="w-44" type="text" aria-label="New topic" placeholder="New topic" value={newTopic} onInput={(e) => setNewTopic(value(e))} />
          <Button type="submit" disabled={!newTopic.trim()}><Plus size={14} />Add topic</Button>
        </form>
        <span class="flex-1" />
        {confirmReset
          ? <><Muted class="text-sm">Discard your changes?</Muted><Button onClick={() => { save(null); setTo('News'); setConfirmReset(false) }}>Restore</Button><Button onClick={() => setConfirmReset(false)}>Keep</Button></>
          : <Button disabled={!edited} title={edited ? undefined : 'This is the original list'} onClick={() => setConfirmReset(true)}>Restore the original list</Button>}
      </div>
    </Dialog>
  )
}
