/** Address helpers of the copy/move/delete engine. Names stay percent-encoded exactly as the server lists them. */

export const isFolder = (url: string) => url.endsWith('/')

/** Drops query and fragment and normalises like a browser does (host case, default port, dot segments). */
export function cleanUrl(url: string): string {
  const u = new URL(url)
  u.hash = ''
  u.search = ''
  return u.href
}

/** Comparison key: the same resource written differently (encoding, localhost vs 127.0.0.1) compares equal. */
export function urlKey(url: string): string {
  let s = cleanUrl(url).replace(/^(https?:\/\/)(localhost|\[::1\])(?=[:/])/, '$1127.0.0.1')
  s = s.replace(/%[0-9a-f]{2}/gi, (m) => {
    const c = String.fromCharCode(parseInt(m.slice(1), 16))
    return /[A-Za-z0-9\-._~!$&'()*+,;=:@]/.test(c) ? c : m.toUpperCase()
  })
  return s
}

export const sameUrl = (a: string, b: string) => urlKey(a) === urlKey(b)

/** Is `url` the folder itself or anything below it? */
export const isInside = (url: string, folder: string) => urlKey(url).startsWith(urlKey(isFolder(folder) ? folder : folder + '/'))

export function parentOf(url: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]*)(\/.*)$/i.exec(url)
  if (!m || m[2] === '/') return null
  const path = m[2].replace(/\/$/, '')
  return m[1] + path.slice(0, path.lastIndexOf('/') + 1)
}

/** Last path segment as in the address (percent-encoded, no trailing slash). */
export function segmentOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)$/i.exec(url)
  return (m?.[1] ?? '').replace(/\/$/, '').split('/').pop() ?? ''
}

export function decodeName(segment: string): string {
  try { return decodeURIComponent(segment) } catch { return segment }
}

/** Readable name of a resource; the host for a server root. */
export function nameOf(url: string): string {
  const s = segmentOf(url)
  if (s) return decodeName(s)
  try { return new URL(url).host || url } catch { return url }
}

/** A typed name as one safe path segment; throws with a reason. */
export function encodeName(name: string): string {
  const n = name.trim().normalize('NFC')
  if (!n) throw new Error('Enter a name')
  if (n === '.' || n === '..') throw new Error(`"${n}" is not a possible name`)
  if (n.includes('/')) throw new Error('A name cannot contain "/"')
  if (/\.(acl|meta)$/i.test(n)) throw new Error('Names ending in .acl or .meta are reserved for permissions and metadata')
  return encodeURIComponent(n)
}

/** Permission and description files belong to their resource; they are never handled as files of their own. */
export const isAuxiliary = (url: string) => /\.(acl|meta)$/i.test(url)

/** Address for reading by people: decoded where that is unambiguous. */
export function displayUrl(url: string): string {
  try { return decodeURI(url) } catch { return url }
}
