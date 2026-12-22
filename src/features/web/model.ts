/** Web page tabs: addresses of the form kitchen:web?url=<address>. */
export const webUri = (url: string) => 'kitchen:web?url=' + encodeURIComponent(url)

export function parseWebUri(uri: string): string | null {
  if (!uri.startsWith('kitchen:web?')) return null
  const u = new URLSearchParams(uri.slice('kitchen:web?'.length)).get('url')
  try { return u && /^https?:$/.test(new URL(u).protocol) ? new URL(u).href : null } catch { return null }
}

export interface Rect { x: number; y: number; width: number; height: number }
/** CSS pixels to window points: the text size setting zooms the app page, not the window. */
export function toPoints(r: Rect, zoom: number): Rect {
  return { x: r.x * zoom, y: r.y * zoom, width: r.width * zoom, height: r.height * zoom }
}
export const sameRect = (a: Rect | null, b: Rect) => !!a && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 0.5
