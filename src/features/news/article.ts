/** Turns a web page or a feed's markup into safe article HTML for the reader. */
import DOMPurify from 'dompurify'
import { Readability } from '@mozilla/readability'
import { fetchText, withoutReferrer } from '../media/net'

const TAGS = ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'q', 'cite', 'pre', 'code', 'kbd', 'samp', 'em', 'strong', 'b', 'i', 'u', 's', 'sub', 'sup', 'small', 'mark', 'abbr', 'time', 'span', 'div', 'section', 'img', 'figure', 'figcaption', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td']
// No class, id, name or style: page content must not pick up or imitate the app's own look, or
// shadow its elements. No srcset, forms, frames, SVG, MathML, media or scripts.
const ATTRS = ['href', 'src', 'alt', 'title', 'width', 'height', 'datetime', 'colspan', 'rowspan', 'lang', 'dir']

/** Safe HTML with absolute links and https pictures. `base` is the page the markup comes from. */
export function sanitizeArticle(html: string, base: string): string {
  // Parse into an inert document: nothing loads until the result is shown.
  const clean = DOMPurify.sanitize(html, { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ATTRS, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false })
  const doc = new DOMParser().parseFromString(clean, 'text/html')
  const abs = (v: string | null) => {
    try {
      const u = new URL(v ?? '', base)
      return v && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : ''
    } catch { return '' }
  }
  for (const a of Array.from(doc.querySelectorAll('a'))) {
    const href = abs(a.getAttribute('href'))
    if (!href) { a.removeAttribute('href'); continue }
    a.setAttribute('href', href)
    a.setAttribute('rel', 'noopener noreferrer')
  }
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = abs(img.getAttribute('src')).replace(/^http:/, 'https:')
    const pixel = [img.getAttribute('width'), img.getAttribute('height')].some((v) => v !== null && Number(v) <= 2)
    if (!src || pixel) { img.remove(); continue }
    img.setAttribute('src', src)
    img.setAttribute('loading', 'lazy')
    withoutReferrer(img)
    img.removeAttribute('width')
    img.removeAttribute('height')
  }
  return doc.body.innerHTML
}

export interface Article { title: string; byline: string; html: string; url: string }

/** The article of a web page, or null if the page has none (video pages, link lists). */
export function extractArticle(page: string, url: string): Article | null {
  const doc = new DOMParser().parseFromString(page, 'text/html')
  const b = doc.createElement('base')
  b.href = url
  doc.head.prepend(b)
  // Lazy pictures keep their address in data-src.
  for (const img of Array.from(doc.querySelectorAll('img[data-src]'))) if (!/^https?:/.test(img.getAttribute('src') ?? '')) img.setAttribute('src', img.getAttribute('data-src')!)
  for (const a of Array.from(doc.querySelectorAll('a[href^="#"]'))) if (/^\s*skip\b/i.test(a.textContent ?? '')) a.remove()
  const r = new Readability(doc, { charThreshold: 300 }).parse()
  if (!r?.content || (r.length ?? 0) < 200) return null
  return { title: r.title ?? '', byline: (r.byline ?? '').slice(0, 200), html: sanitizeArticle(r.content, url), url }
}

export async function loadArticle(link: string): Promise<Article | null> {
  const r = await fetchText(link, 'text/html, application/xhtml+xml;q=0.9')
  return extractArticle(r.text, r.url)
}
