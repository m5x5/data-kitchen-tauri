// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as $rdf from 'rdflib'
import { parseWith } from '../src/features/media/rdf'
import { normFeeds } from '../src/features/media/model'
import { extractArticle, sanitizeArticle } from '../src/features/news/article'
import { addFeed, addTopic, mergeStories, parseFeed, parseFeedList, removeFeed, removeTopic, updateFeed, type Story } from '../src/features/news/feeds'

const original = () => parseFeedList(parseWith($rdf), readFileSync(`${process.cwd()}/src/features/news/data/feeds.ttl`, 'utf8'))

describe('feed list', () => {
  it('reads the original list completely', () => {
    const l = original()
    const ttl = readFileSync(`${process.cwd()}/src/features/news/data/feeds.ttl`, 'utf8')
    expect(l.feeds.length).toBe((ttl.match(/dcat:accessURL/g) ?? []).length)
    expect(l.topics.length).toBeGreaterThan(2)
    expect(normFeeds(l)).toEqual(l)
  })
  it('can be edited', () => {
    let l = original()
    const n = l.feeds.length
    expect(addFeed(l, { url: 'javascript:x', title: 'x', topic: l.topics[0].id }, 'i')).toMatch(/https/)
    expect(addFeed(l, { ...l.feeds[0] }, 'i')).toMatch(/already/)
    l = addFeed(l, { url: 'https://example.org/feed', title: 'E', topic: l.topics[0].id }, 'i') as typeof l
    expect(l.feeds).toHaveLength(n + 1)
    expect(updateFeed(l, 'i', { title: 'F' }).feeds[n].title).toBe('F')
    expect(removeFeed(l, 'i').feeds).toHaveLength(n)
    expect(removeTopic(l, l.topics[0].id)).toBe(l)
    const t = addTopic(l, 'New', 't')
    expect(removeTopic(t, 't').topics).toEqual(l.topics)
  })
})

describe('feeds', () => {
  it('reads RSS with namespaces, CDATA and pictures', () => {
    const f = parseFeed(`\uFEFF<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>My &amp; Site</title>
      <image><title>Logo</title></image>
      <item><title><![CDATA[<b>Hello</b> &amp; bye]]></title><link>/a</link><description>Short &lt;i&gt;text&lt;/i&gt;</description><content:encoded><![CDATA[<p>Long</p>]]></content:encoded><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><media:thumbnail url="http://x.example/t.jpg"/></item>
      <item><title>No link</title><guid isPermaLink="false">abc</guid></item><item><title>Twice</title><link>/a</link></item><item/>
    </channel></rss>`, 'https://x.example/feed')
    expect(f.title).toBe('My & Site')
    expect(f.stories).toHaveLength(2)
    expect(f.stories[0]).toMatchObject({ title: 'Hello & bye', link: 'https://x.example/a', summary: 'Short text', html: '<p>Long</p>', image: 'https://x.example/t.jpg', date: Date.UTC(2026, 11, 21, 10) })
    expect(f.stories[1]).toMatchObject({ link: '', date: 0 })
  })
  it('reads Atom and takes the story link, not self or replies', () => {
    const f = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><title type="html">T</title><link rel="replies" href="https://x.example/r"/><link rel="alternate" href="https://x.example/s"/><updated>2026-12-21T10:00:00Z</updated><summary>S</summary></entry></feed>', 'https://x.example/')
    expect(f.stories[0]).toMatchObject({ link: 'https://x.example/s', summary: 'S', date: Date.UTC(2026, 11, 21, 10) })
  })
  it('reads RSS 1.0 (RDF)', () => {
    const f = parseFeed('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>R</title></channel><item><title>T</title><link>https://x.example/1</link><dc:date>2026-12-21</dc:date></item></rdf:RDF>', 'https://x.example/')
    expect([f.title, f.stories[0].link]).toEqual(['R', 'https://x.example/1'])
  })
  it('never passes script links on', () => {
    const f = parseFeed('<rss><channel><item><title>x</title><link>javascript:alert(1)</link></item></channel></rss>', 'https://x.example/')
    expect(f.stories[0].link).toBe('')
  })
  it('explains what is wrong', () => {
    expect(() => parseFeed('<!doctype html><html><body><p>x<br></body></html>', 'https://x.example/')).toThrow(/web page/)
    expect(() => parseFeed('<rss><channel>', 'https://x.example/')).toThrow(/damaged/)
    expect(() => parseFeed('<svg/>', 'https://x.example/')).toThrow(/not an RSS/)
  })
  it('mixes sources by date', () => {
    const s = (id: string, date: number) => ({ id, date }) as Story
    expect(mergeStories([[s('a', 9), s('b', 8), s('c', 7)], [s('d', 1), s('a', 9)]], 2).map((x) => x.id)).toEqual(['a', 'b', 'd'])
  })
})

describe('article clean-up', () => {
  const clean = (h: string) => sanitizeArticle(h, 'https://news.example/dir/page')
  it('removes everything that runs, frames, imitates or tracks', () => {
    const out = clean(`<p class="fixed inset-0" id="dk-chrome" style="position:fixed" onclick="x()" data-a="1">Text</p><script>x()</script><style>*{}</style><iframe src="https://e.example"></iframe><form action="/x"><input name="q"><button>Go</button></form>
      <svg onload="x()"><a href="javascript:x()">s</a></svg><math><mtext></mtext></math><img src="x" onerror="x()"><img src="https://t.example/p.gif" width="1" height="1"><img src="data:image/png;base64,AAAA"><object data="x"></object><video src="v.mp4"></video><a href="javascript:x()">j</a><a href="  JaVaScRiPt:x()">k</a><a name="body" href="dkmusic://localhost/a">m</a><link rel="stylesheet" href="x"><meta http-equiv="refresh" content="0"><base href="https://e.example">`)
    expect(out).toContain('<p>Text</p>')
    expect(out).not.toMatch(/script|style|class|\bid=|name=|onclick|onerror|onload|iframe|<form|<input|<button|<svg|<math|data:|t\.example|object|video|dkmusic|<link|<meta|<base/i)
  })
  it('makes links and pictures absolute, and pictures https without referrer', () => {
    const out = clean('<a href="../a?b=1#c">x</a><img src="i.jpg" srcset="big.jpg 2x" alt="Alt"><img src="http://p.example/i.png">')
    expect(out).toContain('href="https://news.example/a?b=1#c"')
    expect(out).toContain('src="https://news.example/dir/i.jpg"')
    expect(out).toContain('src="https://p.example/i.png"')
    expect(out.match(/referrerpolicy="no-referrer"/g)).toHaveLength(2)
    expect(out).not.toContain('srcset')
  })
  it('stays clean when parsed again (no mutation tricks)', () => {
    for (const h of ['<svg></p><style><a id="</style><img src=1 onerror=x()>">', '<noscript><p title="</noscript><img src=x onerror=x()>">', '<table><td><template><img src=x onerror=x()></template></td></table>', '<!--><img src=x onerror=x()>-->']) {
      const d = document.createElement('div')
      d.innerHTML = clean(h)
      expect(d.querySelector('[onerror],script,style,template')).toBeNull()
    }
  })
  it('finds the article of a page', () => {
    const body = Array.from({ length: 8 }, (_, i) => `<p>Paragraph ${i} with enough words, commas, and sentences to count as an article text for the reader.</p>`).join('')
    const a = extractArticle(`<html><head><title>Big news - Site</title></head><body><nav><a href="/">Home</a></nav><article><p><a href="#main">Skip to content</a></p><h1>Big news</h1>${body}<script>x()</script></article><footer>Imprint</footer></body></html>`, 'https://news.example/s')!
    expect(a.html).toContain('Paragraph 7')
    expect(a.html).not.toMatch(/Imprint|script|Skip/)
    expect(extractArticle('<html><body><p>Video</p></body></html>', 'https://news.example/s')).toBeNull()
  })
})
