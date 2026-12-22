import { useState } from 'preact/hooks'
import { Bookmark, Trash2, ArrowUp, ArrowDown, Plus } from 'lucide-preact'
import { useStore } from '../../store'
import { addBookmark, isBookmarked, moveBookmark, removeBookmark, updateBookmark } from '../../core/config'
import { checkAddress } from '../../core/check'
import { Button, Code, IconButton, Input, Muted, Page, PageTitle } from '../../ui/kit'
import { defineFeature } from '../types'
import { go } from '../shared'

function BookmarksPage() {
  const s = useStore()
  const [label, setLabel] = useState('')
  const [uri, setUri] = useState('')
  const list = s.config.bookmarks
  const set = (b: typeof list) => s.setConfig({ bookmarks: b })
  const cell = 'border-b border-border px-2 py-1.5 text-left align-middle'
  return (
    <Page>
      <PageTitle>Bookmarks</PageTitle>
      <Muted class="mb-4">Saved in the app settings and shown in the Bookmarks menu (⌥⌘1–9 for the first nine) and the bookmarks bar. Shortcuts like <Code>./public/</Code> work here too.</Muted>
      <table class="w-full text-base">
        <thead><tr><th class={cell + ' text-sm font-medium text-muted'}>Label</th><th class={cell + ' text-sm font-medium text-muted'}>Address</th><th class={cell} /></tr></thead>
        <tbody>
          {list.map((b, i) => (
            <tr key={b.id} data-bookmark={b.uri}>
              <td class={cell}><Input class="w-full" value={b.label} aria-label="Label" onSave={(label) => set(updateBookmark(list, b.id, { label }))} /></td>
              <td class={cell}><Input mono class="w-full" value={b.uri} aria-label="Address" check={checkAddress} onSave={(uri) => set(updateBookmark(list, b.id, { uri }))} /></td>
              <td class={cell + ' w-px whitespace-nowrap'}>
                <IconButton size="icon-sm" label="Open" onClick={go(b.uri)}><Bookmark size={14} /></IconButton>
                <IconButton size="icon-sm" label="Move up" disabled={i === 0} onClick={() => set(moveBookmark(list, b.id, -1))}><ArrowUp size={14} /></IconButton>
                <IconButton size="icon-sm" label="Move down" disabled={i === list.length - 1} onClick={() => set(moveBookmark(list, b.id, 1))}><ArrowDown size={14} /></IconButton>
                <IconButton size="icon-sm" variant="danger" label="Delete" onClick={() => set(removeBookmark(list, b.id))}><Trash2 size={14} /></IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form class="mt-3 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (!uri.trim()) return; if (isBookmarked(list, uri.trim(), s.full)) return s.toast('info', 'This address is already in the list'); set(addBookmark(list, uri.trim(), label)); setLabel(''); setUri('') }}>
        <Input class="flex-1" placeholder="Label" value={label} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} aria-label="New bookmark label" />
        <Input mono class="flex-1" placeholder="https://… or ./…" value={uri} onInput={(e) => setUri((e.target as HTMLInputElement).value)} aria-label="New bookmark address" />
        <Button type="submit" variant="primary"><Plus size={14} />Add</Button>
      </form>
    </Page>
  )
}

export default defineFeature({ id: 'bookmarks', title: 'Bookmarks', icon: Bookmark, page: BookmarksPage, builtin: true })
