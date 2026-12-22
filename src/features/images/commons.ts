/**
 * Wikimedia Commons categories.
 *
 * Request and paging follow open-media-player 0.3.7, src/omp-images/sources/commons-fetch.js
 * (MIT; licence text in data/LICENSE). Values that contain HTML become plain text.
 */
import { plainText } from '../media/archive'
import { fetchJson, safeHttpUrl } from '../media/net'

export interface CommonsImage {
  title: string
  thumb: string
  thumbWidth: number
  thumbHeight: number
  /** The original file. Can be a TIFF or a PDF the web view cannot show. */
  file: string
  mime: string
  width: number
  height: number
  page: string
  artist: string
  license: string
  licenseUrl: string
  description: string
}

/** "Category:…" from a Commons address, or ''. */
export function categoryOf(url: string): string {
  try {
    const u = new URL(url)
    if (u.hostname !== 'commons.wikimedia.org') return ''
    const t = decodeURIComponent(/^\/wiki\/(.+)$/.exec(u.pathname)?.[1] ?? '') || u.searchParams.get('title') || ''
    const title = t.replace(/_/g, ' ').trim()
    return /^Category:./i.test(title) ? title : ''
  } catch { return '' }
}

export function commonsUrl(category: string, cont?: string | null): string {
  const p = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'categorymembers', gcmtitle: category, gcmtype: 'file', gcmlimit: '60',
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '330', iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|ImageDescription',
  })
  if (cont) p.set('gcmcontinue', cont)
  return `https://commons.wikimedia.org/w/api.php?${p}`
}

/** Only Wikimedia's own hosts, without the campaign parameters. */
function wikimedia(url: unknown): string {
  const s = safeHttpUrl(typeof url === 'string' ? url : '')
  if (!s) return ''
  const u = new URL(s)
  return u.protocol === 'https:' && u.hostname.endsWith('.wikimedia.org') ? u.origin + u.pathname : ''
}

export function parseCommons(data: any): { images: CommonsImage[]; next: string | null } {
  if (data?.error) throw new Error(`Wikimedia Commons: ${data.error.info ?? data.error.code}`)
  const pages: any[] = Object.values(data?.query?.pages ?? {})
  pages.sort((a, b) => String(a.title).localeCompare(String(b.title), 'en', { numeric: true }))
  const images: CommonsImage[] = []
  for (const p of pages) {
    const i = p.imageinfo?.[0]
    const thumb = wikimedia(i?.thumburl)
    if (!thumb) continue
    const m = (k: string) => plainText(String(i.extmetadata?.[k]?.value ?? ''))
    images.push({
      title: String(p.title ?? '').replace(/^File:/, '').replace(/\.[a-z]{3,4}$/i, ''), thumb, thumbWidth: i.thumbwidth || 330, thumbHeight: i.thumbheight || 330,
      file: wikimedia(i.url), mime: String(i.mime ?? ''), width: i.width || 0, height: i.height || 0, page: wikimedia(i.descriptionurl),
      artist: m('Artist') || 'Unknown author', license: m('LicenseShortName') || 'License not stated', licenseUrl: safeHttpUrl(m('LicenseUrl')), description: m('ImageDescription').slice(0, 600),
    })
  }
  return { images, next: data?.continue?.gcmcontinue ?? null }
}

export const loadCategory = async (category: string, cont: string | null, signal?: AbortSignal) =>
  // Wikimedia asks scripts to name themselves; this names the app, not the user.
  parseCommons(await fetchJson(commonsUrl(category, cont), 'Wikimedia Commons', { signal, headers: { 'Api-User-Agent': 'DataKitchen/2 (desktop app)' } }))

/** Wikimedia only makes these widths. */
const STEPS = [330, 500, 960, 1280, 1920, 3840]
const SHOWABLE = /^image\/(jpeg|png|gif|webp|svg\+xml)$/

/** The smallest version at least `want` pixels wide; the original only if the web view can show it. */
export function imageAt(img: CommonsImage, want: number): string {
  const step = STEPS.find((s) => s >= want) ?? STEPS[STEPS.length - 1]
  const scaled = (w: number) => img.thumb.replace(/\/([^/]*?)\d+px-([^/]*)$/, `/$1${w}px-$2`)
  const vector = img.mime === 'image/svg+xml'
  if (step < img.width || vector) return scaled(step)
  if (SHOWABLE.test(img.mime) && img.file) return img.file
  const below = STEPS.filter((s) => s < img.width).pop()
  return below ? scaled(below) : img.thumb
}
