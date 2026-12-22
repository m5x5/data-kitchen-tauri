/**
 * Feed list and RSS/Atom parsing.
 *
 * The parsing follows sol-components 3.0.2, web/utils/feed-fetch.js (MIT, Copyright (c) 2026
 * Jeff Zucker; licence text in data/LICENSE). Everything from a feed becomes plain text here,
 * except `html`, which must go through sanitizeArticle() before it is shown.
 */
import { plainText } from '../media/archive'
import type { Feed, FeedList } from '../media/model'
import { fetchText, safeHttpUrl } from '../media/net'
import { Doc, NS, type ParseTurtle } from '../media/rdf'

export interface Story {
  id: string
  title: string
  link: string
  summary: string
  /** The feed's own, UNTRUSTED markup of the story. */
  html: string
  image: string
  /** ms since 1970, 0 if the feed gives none. */
  date: number
  source: string
}

const BASE = 'https://data-kitchen.invalid/feeds.ttl'

export function parseFeedList(parse: ParseTurtle, ttl: string): FeedList {
  const d = new Doc(parse(ttl, BASE))
  const local = (u: string) => u.split('#').pop()!
  const topics = d.subjects(NS.skos + 'topConceptOf', BASE + '#Feeds').map((t) => ({ id: local(t), label: d.one(t, NS.skos + 'prefLabel') || local(t) }))
  const feeds = d.all(BASE + '#catalog', NS.dcat + 'dataset').map((s): Feed => ({
    id: local(s), title: d.one(s, NS.dct + 'title'), url: safeHttpUrl(d.one(s, NS.dcat + 'accessURL')), topic: local(d.one(s, NS.dcat + 'theme')),
  }))
  return { topics, feeds: feeds.filter((f) => f.url && topics.some((t) => t.id === f.topic)) }
}

function first(el: Element, ...tags: string[]): Element | null {
  for (const t of tags) {
    const f = el.getElementsByTagName(t)[0]
    if (f) return f
  }
  return null
}
const text = (el: Element, ...tags: string[]) => first(el, ...tags)?.textContent?.trim() ?? ''

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif)(\?|#|$)/i
const httpsImage = (u: string, base: string) => (u ? safeHttpUrl(u, base).replace(/^http:/, 'https:') : '')

function pickImage(el: Element, html: string, base: string): string {
  for (const tag of ['media:thumbnail', 'media:content', 'enclosure']) {
    for (const m of Array.from(el.getElementsByTagName(tag))) {
      const url = m.getAttribute('url') ?? ''
      const type = m.getAttribute('type') ?? ''
      const image = type.startsWith('image/') || m.getAttribute('medium') === 'image' || (!type && (tag === 'media:thumbnail' || IMAGE_EXT.test(url)))
      if (url && image) return httpsImage(url, base)
    }
  }
  if (!html) return ''
  return httpsImage(new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')?.getAttribute('src') ?? '', base)
}

function pickLink(el: Element, base: string): string {
  const links = Array.from(el.getElementsByTagName('link')).filter((l) => l.parentNode === el)
  const plain = links.find((l) => l.textContent?.trim())?.textContent?.trim()
  // Atom: rel="alternate" (or none) is the story; "self", "replies" and "enclosure" are not.
  const atom = links.find((l) => l.getAttribute('href') && [null, 'alternate'].includes(l.getAttribute('rel')))?.getAttribute('href')
  for (const c of [plain, atom]) {
    const u = c && !/\s/.test(c) ? safeHttpUrl(c, base) : ''
    if (u) return u
  }
  // A guid counts only if it is a full address.
  return safeHttpUrl(text(el, 'guid', 'id'))
}

export function parseFeed(xml: string, url: string): { title: string; stories: Story[] } {
  const dom = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, '').trim(), 'text/xml')
  if (dom.getElementsByTagName('parsererror').length) {
    throw new Error(/^\s*(<!doctype html|<html)/i.test(xml) ? 'The site sent a web page instead of a feed.' : 'The feed is damaged and cannot be read.')
  }
  const root = dom.documentElement
  if (!/^(rss|feed|rdf:RDF)$/i.test(root.nodeName)) throw new Error('This address is not an RSS or Atom feed.')
  const channel = first(root, 'channel') ?? root
  const title = plainText(Array.from(channel.children).find((c) => c.nodeName === 'title')?.textContent ?? '')
  let els = Array.from(dom.getElementsByTagName('item'))
  if (!els.length) els = Array.from(dom.getElementsByTagName('entry'))
  const stories: Story[] = []
  const seen = new Set<string>()
  for (const el of els) {
    const html = text(el, 'content:encoded', 'content', 'description', 'summary')
    const link = pickLink(el, url)
    const name = plainText(text(el, 'title'))
    const summary = plainText(text(el, 'description', 'summary') || html)
    if (!link && !name && !summary) continue
    const id = link || `${url}#${name}|${text(el, 'guid', 'id')}`
    if (seen.has(id)) continue
    seen.add(id)
    const t = Date.parse(text(el, 'pubDate', 'published', 'updated', 'dc:date'))
    stories.push({ id, title: name || summary.slice(0, 90) || 'Untitled', link, summary: summary.slice(0, 600), html, image: pickImage(el, html, link || url), date: Number.isFinite(t) ? t : 0, source: title })
  }
  return { title, stories }
}

const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5'
const cache = new Map<string, { at: number; stories: Story[]; title: string }>()
const FRESH_MS = 10 * 60_000

/** A feed's stories; asked again only after ten minutes or on reload. */
export async function loadFeed(feed: Pick<Feed, 'url' | 'title'>, force = false): Promise<{ title: string; stories: Story[] }> {
  let hit = cache.get(feed.url)
  if (!hit || force || Date.now() - hit.at >= FRESH_MS) {
    const r = await fetchText(feed.url, FEED_ACCEPT)
    hit = { at: Date.now(), ...parseFeed(r.text, r.url) }
    cache.set(feed.url, hit)
  }
  const source = feed.title || hit.title
  return { title: hit.title, stories: hit.stories.map((s) => ({ ...s, source })) }
}

export const byDate = (a: Story, b: Story) => b.date - a.date

/** Newest first, but no source may fill the list alone. */
export function mergeStories(lists: Story[][], perSource = 15): Story[] {
  const seen = new Set<string>()
  return lists.flatMap((l) => [...l].sort(byDate).slice(0, perSource)).sort(byDate).filter((s) => !seen.has(s.id) && !!seen.add(s.id))
}

// ---- editing ----

/** The new list, or why it is not possible. */
export function addFeed(list: FeedList, feed: Omit<Feed, 'id'>, id: string): FeedList | string {
  const url = safeHttpUrl(feed.url)
  if (!url) return 'Enter a full address starting with https://'
  const same = list.feeds.find((f) => f.url === url)
  if (same) return `“${same.title}” already uses this address.`
  if (!list.topics.some((t) => t.id === feed.topic)) return 'Choose a topic.'
  return { ...list, feeds: [...list.feeds, { ...feed, url, id }] }
}
export const updateFeed = (l: FeedList, id: string, patch: Partial<Omit<Feed, 'id'>>): FeedList => ({ ...l, feeds: l.feeds.map((f) => (f.id === id ? { ...f, ...patch } : f)) })
export const removeFeed = (l: FeedList, id: string): FeedList => ({ ...l, feeds: l.feeds.filter((f) => f.id !== id) })
export const addTopic = (l: FeedList, label: string, id: string): FeedList => ({ ...l, topics: [...l.topics, { id, label }] })
export const renameTopic = (l: FeedList, id: string, label: string): FeedList => ({ ...l, topics: l.topics.map((t) => (t.id === id ? { ...t, label } : t)) })
/** Only empty topics, and never the last one. */
export const removeTopic = (l: FeedList, id: string): FeedList => (l.topics.length > 1 && !l.feeds.some((f) => f.topic === id) ? { ...l, topics: l.topics.filter((t) => t.id !== id) } : l)
