/**
 * Markdown and Mermaid sources come from pods and the web, so their output is untrusted: it is
 * sanitised (DOMPurify), and shown in a shadow root that its styles cannot leave.
 */
import DOMPurify from 'dompurify'

/** http(s), mailto and in-page links; everything else (javascript:, data:, file:, kitchen:) is dropped. */
export function safeHref(href: string | null, base: string): string | null {
  if (!href) return null
  if (href.startsWith('#')) return href
  try {
    const u = new URL(href, base || undefined)
    return /^(https?|mailto):$/.test(u.protocol) ? u.href : null
  } catch { return null }
}

export function sanitizeHtml(html: string, base: string): HTMLElement {
  const body = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'video', 'audio', 'source', 'picture', 'dialog', 'template', 'slot'],
    FORBID_ATTR: ['style', 'srcset', 'ping', 'autofocus', 'tabindex', 'popover', 'popovertarget', 'slot', 'name', 'background'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement
  body.querySelectorAll('a').forEach((a) => {
    const h = safeHref(a.getAttribute('href'), base)
    if (h) a.setAttribute('href', h); else a.removeAttribute('href')
    a.removeAttribute('target')
  })
  body.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? ''
    const h = /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src) ? src : safeHref(src, base)
    if (h && !h.startsWith('#') && !h.startsWith('mailto:')) img.setAttribute('src', h); else img.removeAttribute('src')
    img.setAttribute('referrerpolicy', 'no-referrer')
    img.setAttribute('loading', 'lazy')
  })
  return body
}

/** CSS of a diagram: nothing that loads from elsewhere. */
export function safeCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
    // Escapes can spell a forbidden word, so they are resolved first.
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => { const c = parseInt(h, 16); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '' })
    .replace(/\\/g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(?!["']?#)[^)]*\)?/gi, 'none')
    .replace(/(image-set|src|expression)\s*\(/gi, 'none(')
}

export function sanitizeSvg(svg: string): SVGElement | null {
  const root = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
    FORBID_TAGS: ['foreignObject', 'image', 'feImage', 'use', 'script', 'animate', 'set'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement
  const el = root.querySelector('svg')
  if (!el) return null
  el.querySelectorAll('style').forEach((s) => { s.textContent = safeCss(s.textContent ?? '') })
  el.querySelectorAll('*').forEach((n) => {
    const st = n.getAttribute('style')
    if (st) n.setAttribute('style', safeCss(st))
  })
  el.querySelectorAll('a').forEach((a) => {
    const h = safeHref(a.getAttribute('href') ?? a.getAttribute('xlink:href'), '')
    a.removeAttribute('xlink:href'); a.removeAttribute('target')
    if (h) a.setAttribute('href', h); else a.removeAttribute('href')
  })
  return el as unknown as SVGElement
}
