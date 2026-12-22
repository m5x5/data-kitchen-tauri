// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as $rdf from 'rdflib'
import { buildArchiveQuery, freeTextQuery, parseItem, parseSearch, plainText, rightsLabel, unswap } from '../src/features/media/archive'
import { parseImages, parseLibrary, parsePlaylists, playlistTracks } from '../src/features/media/library'
import { filterAlbums, groupAlbums, type LocalTrack } from '../src/features/media/local'
import { normalizeDoc, toggleFavourite, validTemplate } from '../src/features/media/model'
import { charsetOf, decodeText, eachLimited, safeHttpUrl } from '../src/features/media/net'
import { parseWith } from '../src/features/media/rdf'
import { formatTime } from '../src/features/media/types'
import { parseEngines, searchUrl } from '../src/features/search/engines'
import { parseSources, calendarUrl } from '../src/features/calendar/sources'
import { categoryOf, imageAt, parseCommons } from '../src/features/images/commons'

const parse = parseWith($rdf)
const read = (p: string) => readFileSync(`${process.cwd()}/src/features/${p}`, 'utf8')
const dir = (p: string) => Object.fromEntries(readdirSync(`${process.cwd()}/src/features/music/data/${p}`).filter((f) => f.endsWith('.ttl')).map((f) => [`${p}/${f}`, read(`music/data/${p}/${f}`)]))

describe('the bundled libraries', () => {
  it.each(['music', 'movies', 'spoken-word'])('%s: every artist belongs to a genre and leads to an archive.org search', (id) => {
    const lib = parseLibrary(parse, read(`${id}/data/genres.ttl`), read(`${id}/data/agents.ttl`))
    expect(lib.genres.length).toBeGreaterThan(1)
    expect(lib.agents.length).toBeGreaterThan(10)
    const ids = new Set(lib.genres.map((g) => g.id))
    expect(lib.agents.filter((a) => !ids.has(a.genre))).toEqual([])
    expect(lib.agents.filter((a) => !buildArchiveQuery(a.page)).map((a) => a.page)).toEqual([])
    for (const g of lib.genres) expect(lib.agents.some((a) => a.genre === g.id), g.label).toBe(true)
  })
  it('playlists lead to playable tracks', () => {
    const [p, r] = [dir('playlists'), dir('releases')]
    const agents = read('music/data/agents.ttl')
    const lists = parsePlaylists(parse, p)
    expect(lists.length).toBe(Object.keys(p).length)
    for (const l of lists) {
      const t = playlistTracks(parse, l.id, p, r, agents)
      expect(t.length, l.title).toBe(l.count)
      expect(t.filter((x) => !x.url.startsWith('https://archive.org/download/') || !x.title).map((x) => x.url), l.title).toEqual([])
      expect(t.filter((x) => /urn:|https?:/.test(x.artist + x.title)).map((x) => x.artist), l.title).toEqual([])
    }
    // This one carries its tracks itself instead of pointing into a release file.
    expect(playlistTracks(parse, 'playlists/Neil_Young.ttl', p, r, agents)[0]).toMatchObject({ title: 'After the Gold Rush', artist: 'Neil Young', duration: 226 })
  })
  it('image collections are Commons categories', () => {
    const libs = parseImages(parse, read('images/data/images.ttl'))
    expect(libs.map((l) => l.label)).toEqual(['Art', 'Life'])
    const all = libs.flatMap((l) => l.topics.flatMap((t) => t.collections))
    expect(all.length).toBeGreaterThan(600)
    expect(all.filter((c) => !categoryOf(c.page)).map((c) => c.page)).toEqual([])
  })
  it('search engines and calendars', () => {
    const e = parseEngines(parse, read('search/data/search-engines.ttl'))
    expect(e.map((x) => x.label)).toEqual(['DuckDuckGo', 'Google', 'Wikipedia', 'prefix.cc', 'LOV', 'Etymology', 'YouTube', 'Wayback', 'DBpedia'])
    expect(e.every((x) => validTemplate(x.template))).toBe(true)
    expect(searchUrl(e[0], ' a&b=c/d ')).toBe('https://duckduckgo.com/?q=a%26b%3Dc%2Fd')
    const s = parseSources(parse, read('calendar/data/calendar-settings.ttl'))
    expect(s).toHaveLength(3)
    expect(s.every((x) => x.url.startsWith('https://') && x.label)).toBe(true)
    expect(calendarUrl('webcal://example.org/a.ics')).toBe('https://example.org/a.ics')
    expect(calendarUrl('javascript:alert(1)')).toBe('')
  })
})

describe('Internet Archive', () => {
  it('builds searches from landing pages and free text', () => {
    expect(buildArchiveQuery('https://archive.org/details/GratefulDead')).toBe('collection:GratefulDead')
    expect(buildArchiveQuery('https://archive.org/search?query=a&and[]=b')).toBe('a AND b')
    expect(buildArchiveQuery('https://evil.example/details/x')).toBeNull()
    expect(freeTextQuery('  walt "whitman" OR) ', 's:x')).toBe('(walt AND whitman AND or) AND s:x')
    expect(freeTextQuery(' ():* ', 's:x')).toBeNull()
  })
  it('reads search results, hides films without a playable file and keeps one copy', () => {
    const docs = [{ identifier: 'a', title: 'Film', downloads: 5, format: ['MPEG2'] }, { identifier: 'b', title: 'Film', downloads: 1, format: ['h.264'] }, { identifier: 'c', title: 'FILM ', downloads: 9, format: 'MPEG4' }, {}]
    const r = parseSearch({ response: { numFound: 40, docs } }, 'video')
    expect(r.items.map((i) => i.id)).toEqual(['c'])
    expect([r.total, r.rows]).toEqual([40, 4])
    expect(parseSearch({}, 'audio')).toEqual({ items: [], total: 0, rows: 0 })
  })
  it('offers one entry per recording, in a format the player can use', () => {
    const files = [
      { name: 'd1/01 a?.flac', source: 'original', title: 'One', length: '61.5' }, { name: 'd1/01 a?.mp3', source: 'derivative', original: 'd1/01 a?.flac', length: '01:01' },
      { name: 'b.ogg', source: 'original' }, { name: 'secret.mp3', private: 'true' }, { name: 'cover.jpg' },
    ]
    const d = parseItem({ metadata: { title: ['T'], creator: 'Various Artists', licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' }, files }, 'x', 'audio')
    expect(d.tracks.map((t) => [t.url, t.title, t.duration])).toEqual([['https://archive.org/download/x/d1/01%20a%3F.mp3', 'One', 61], ['https://archive.org/download/x/b.ogg', 'b', undefined]])
    expect(d.rights).toBe('Public domain')
    expect(parseItem({ metadata: { 'access-restricted-item': 'true' }, files }, 'x', 'audio')).toMatchObject({ restricted: true, tracks: [] })
  })
  it('names a single file after its item, and repairs byte-swapped tags', () => {
    const d = parseItem({ metadata: { title: 'About Bananas' }, files: [{ name: 'AboutBan1935.mp4', creator: '\u5700\u6100\u6c00\u7400\u2000\u5700' }] }, 'x', 'video')
    expect(d.tracks[0]).toMatchObject({ title: 'About Bananas', artist: 'Walt W' })
    const two = parseItem({ metadata: { title: 'About Bananas' }, files: [{ name: 'AboutBan1935_512kb.mp4', source: 'derivative', original: 'AboutBan1935.mpeg' }, { name: 'AboutBan1935_edit.mp4', source: 'original' }] }, 'AboutBan1935', 'video')
    expect(two.tracks.map((t) => t.title)).toEqual(['About Bananas', 'AboutBan1935 edit'])
    expect(unswap('坂本 龍一')).toBe('坂本 龍一')
  })
  it('names the licence', () => {
    expect(rightsLabel({ licenseurl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' })).toBe('CC BY-NC-SA 4.0')
    expect(rightsLabel({ 'possible-copyright-status': 'NOT_IN_COPYRIGHT' })).toBe('Public domain')
    expect(rightsLabel({ licenseurl: 'http://creativecommons.org/licenses/publicdomain/' })).toBe('Public domain')
    expect(rightsLabel({})).toBe('')
  })
  it('turns markup into text without running it', () => {
    expect(plainText('<p>a</p><p>b &amp; c<script>evil()</script></p><img src=x onerror=evil()>')).toBe('a b & c')
  })
})

describe('Wikimedia Commons', () => {
  const page = (o = {}) => ({ query: { pages: { 1: { title: 'File:A.tif', imageinfo: [{ thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/A.tif/lossy-page1-330px-A.tif.jpg?utm_source=x', url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/A.tif?utm_source=x', descriptionurl: 'https://commons.wikimedia.org/wiki/File:A.tif', mime: 'image/tiff', width: 3000, height: 2000, extmetadata: { Artist: { value: '<a href="x">Ada</a>' }, LicenseShortName: { value: 'CC BY 4.0' }, LicenseUrl: { value: 'javascript:alert(1)' } }, ...o }] } } }, continue: { gcmcontinue: 'n' } })
  it('reads author and licence as text and drops tracking parameters', () => {
    const { images: [i], next } = parseCommons(page())
    expect(i).toMatchObject({ title: 'A', artist: 'Ada', license: 'CC BY 4.0', licenseUrl: '' })
    expect(i.thumb + i.file).not.toContain('utm_')
    expect(next).toBe('n')
    expect(parseCommons(page({ thumburl: 'https://evil.example/x.jpg' })).images).toEqual([])
    expect(() => parseCommons({ error: { info: 'bad' } })).toThrow('bad')
  })
  it('chooses a size the server makes and the web view can show', () => {
    const [i] = parseCommons(page()).images
    expect(imageAt(i, 900)).toContain('lossy-page1-960px-A.tif.jpg')
    // A TIFF cannot be shown, so the largest scaled version is used.
    expect(imageAt(i, 9000)).toContain('1920px-A.tif.jpg')
    const jpg = { ...i, mime: 'image/jpeg' }
    expect(imageAt(jpg, 2500)).toBe(jpg.file)
    expect(imageAt({ ...jpg, width: 200 }, 100)).toBe(jpg.file)
  })
  it('accepts only Commons categories', () => {
    expect(categoryOf('https://commons.wikimedia.org/wiki/Category:Tarot_1JJ')).toBe('Category:Tarot 1JJ')
    for (const u of ['https://evil.example/wiki/Category:X', 'https://commons.wikimedia.org/wiki/File:X', 'x']) expect(categoryOf(u)).toBe('')
  })
})

describe('local albums', () => {
  const t = (path: string, o: Partial<LocalTrack> = {}): LocalTrack => ({ path, title: null, artist: null, albumArtist: null, album: null, trackNo: null, discNo: null, genre: null, durationSec: null, hasPicture: false, error: null, ...o })
  const folder = (tracks: LocalTrack[]) => ({ id: 'f1', path: '/m', tracks, truncated: false })
  it('groups by album, sorts by disc and number, keeps a compilation together', () => {
    const a = groupAlbums([folder([t('x/2.mp3', { album: 'Mix', artist: 'B', trackNo: 2 }), t('x/1.mp3', { album: 'Mix', artist: 'A', trackNo: 1, hasPicture: true }), t('x/3.mp3', { album: 'Mix', artist: 'A', trackNo: 1, discNo: 2 }), t('Demo/ä #1.mp3')])])
    expect(a.map((x) => [x.title, x.artist, x.tracks.length])).toEqual([['Demo', 'Unknown artist', 1], ['Mix', 'Various artists', 3]])
    expect(a[1].tracks.map((x) => x.title)).toEqual(['1', '2', '3'])
    expect(a[0].tracks[0].url).toBe('dkmusic://localhost/f1/file/Demo/%C3%A4%20%231.mp3')
    expect(a[1].image).toBe('dkmusic://localhost/f1/cover/x/1.mp3')
    expect(filterAlbums(a, 'mix')).toHaveLength(1)
  })
})

describe('the media document', () => {
  it('survives anything in the file and accepts only playable addresses', () => {
    for (const x of [null, 5, [], { favourites: 'x', weather: 1, clocks: {}, calendars: 'no' }]) expect(normalizeDoc(x)).toMatchObject({ favourites: [], feeds: null, weather: { place: null }, clocks: [], calendars: null, volume: 1 })
    const track = { url: 'https://archive.org/download/a/b.mp3', title: 'T' }
    const d = normalizeDoc({ favourites: [{ key: '1', group: 'music', type: 'track', track }, { key: '1', group: 'music', type: 'track', track }, { key: '2', group: 'music', type: 'track', track: { url: 'file:///etc/passwd' } }], clocks: ['Asia/Tokyo', 'Mars/Base'], engines: [{ id: 'a', template: 'javascript:{query}' }, { id: 'b', template: 'https://x.example/?q={query}' }], calendars: [{ url: 'file:///x' }] })
    expect(d.favourites.map((f) => f.key)).toEqual(['1'])
    expect(d.clocks).toEqual(['Asia/Tokyo'])
    expect(d.engines!.map((e) => e.id)).toEqual(['b'])
    expect(d.calendars).toEqual([])
    expect(normalizeDoc(JSON.parse(JSON.stringify(d)))).toEqual(d)
  })
  it('presets no place', () => expect(normalizeDoc(null).weather.place).toBeNull())
  it('toggles favourites', () => {
    const f = { key: 'k', group: 'images' as const, type: 'collection' as const, title: 't', subtitle: '', image: '', page: 'https://commons.wikimedia.org/wiki/Category:X' }
    const on = toggleFavourite([], f, 7)
    expect(on).toEqual([{ ...f, added: 7 }])
    expect(toggleFavourite(on, f)).toEqual([])
  })
})

describe('network helpers', () => {
  it('lets only http(s) addresses through', () => {
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'dkmusic://localhost/x', '', null]) expect(safeHttpUrl(u)).toBe('')
    expect(safeHttpUrl('/a', 'https://x.example/b')).toBe('https://x.example/a')
  })
  it('decodes old charsets', () => {
    expect(charsetOf(null, '<?xml version="1.0" encoding="ISO-8859-1"?>')).toBe('iso-8859-1')
    expect(decodeText(new Uint8Array([0xe4]).buffer, 'text/xml; charset=windows-1252')).toBe('ä')
    expect(decodeText(new TextEncoder().encode('ä').buffer as ArrayBuffer, 'text/xml; charset=nonsense')).toBe('ä')
  })
  it('limits parallel work', async () => {
    let now = 0, max = 0, n = 0
    await eachLimited([1, 2, 3, 4, 5, 6], 2, async () => { max = Math.max(max, ++now); await new Promise((r) => setTimeout(r, 2)); now--; n++ })
    expect([max, n]).toEqual([2, 6])
  })
  it('formats times', () => expect([formatTime(61), formatTime(3661), formatTime(undefined)]).toEqual(['1:01', '1:01:01', '–:––']))
})
