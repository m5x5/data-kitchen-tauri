import { useMemo, useState } from 'preact/hooks'
import { ArrowLeft, Globe, X } from 'lucide-preact'
import { backend } from '../../backend'
import { store } from '../../store'
import { Button, IconButton, Muted, Segmented, Spinner } from '../../ui/kit'
import { hostOf } from '../media/net'
import { ServiceNote, useLoad } from '../media/ui'
import { loadArticle, sanitizeArticle } from './article'
import type { Story } from './feeds'

const PROSE = 'dk-article text-[15px]/[1.65] [overflow-wrap:anywhere] select-text [&_p]:my-3 [&_h1]:mt-6 [&_h1]:text-[19px] [&_h1]:font-semibold [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:font-semibold [&_h4]:mt-4 [&_h4]:font-semibold [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted [&_a:hover]:underline [&_img]:my-3 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-lg [&_figcaption]:text-sm [&_figcaption]:text-muted [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-chrome [&_pre]:p-3 [&_pre]:text-[12.5px] [&_table]:my-3 [&_td]:border [&_td]:border-border [&_td]:p-1.5 [&_th]:border [&_th]:border-border [&_th]:p-1.5 [&_th]:text-left [&_hr]:my-5 [&_hr]:border-t'

const openOutside = (url: string) => void backend.openExternal(url).catch((e) => store.toast('error', String(e)))

/** Links in a story open in the system browser, never in the app's window. */
function openLinks(e: MouseEvent) {
  const a = (e.target as Element).closest?.('a')
  if (!a) return
  e.preventDefault()
  const href = a.getAttribute('href')
  if (href && /^https?:/.test(href)) openOutside(href)
}

/** One story: the page's article, or what the feed itself says. */
export function Reader({ story, onClose, back }: { story: Story; onClose: () => void; back?: boolean }) {
  const { data, error, loading } = useLoad(story.link || null, () => loadArticle(story.link))
  const [pick, setPick] = useState<'page' | 'feed'>('page')
  const feedHtml = useMemo(() => (story.html ? sanitizeArticle(story.html, story.link || 'https://invalid.invalid/') : ''), [story.id])
  const showPage = !!data && (pick === 'page' || !feedHtml)
  const host = hostOf(story.link)
  const html = showPage ? data!.html : loading ? '' : feedHtml
  return (
    <article aria-label={story.title} class="dk-reader flex min-h-0 min-w-85 flex-1 flex-col">
      <div class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        {back && <Button variant="ghost" size="sm" onClick={onClose}><ArrowLeft size={14} />Back to the list</Button>}
        <span class="flex-1" />
        {data && feedHtml && <Segmented value={pick} options={[{ value: 'page', label: 'Article' }, { value: 'feed', label: 'From the feed' }]} onChange={setPick} />}
        {story.link && <Button size="sm" onClick={() => openOutside(story.link)}><Globe size={13} />Open in browser</Button>}
        {!back && <IconButton label="Close the story" size="icon-sm" onClick={onClose}><X size={15} /></IconButton>}
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-7 py-6">
        <div class="mx-auto max-w-170">
          <h1 class="text-[23px]/[1.25] font-[650] tracking-tight select-text">{story.title}</h1>
          <p class="mt-2 text-sm text-muted">{[story.source, showPage ? data!.byline : '', story.date ? new Date(story.date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''].filter(Boolean).join(' · ')}</p>
          {loading && <p aria-live="polite" data-busy class="mt-5 flex items-center gap-2 text-muted"><Spinner />Loading the article from {host}…</p>}
          {!loading && !data && story.link && <p class="mt-5 rounded-lg border border-border bg-chrome-2 px-3 py-2 text-sm text-muted">{error ?? 'No article text was found on this page.'} {feedHtml ? 'This is the text from the feed.' : ''}</p>}
          {html && <div class={PROSE} onClick={openLinks} dangerouslySetInnerHTML={{ __html: html }} />}
          {!html && !loading && <Muted class="mt-5">{story.summary || 'The feed gives no text for this story.'}</Muted>}
          {story.link && <ServiceNote class="mt-8 border-t border-border pt-3">Loaded from {host} without cookies, login or scripts. Pictures come from the servers the article names.</ServiceNote>}
        </div>
      </div>
    </article>
  )
}
