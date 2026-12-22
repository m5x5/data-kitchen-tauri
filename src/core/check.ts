/** Checks for text fields that save by themselves: null = fine, otherwise the reason shown below the field. */
import { expandUri } from './uri'

/** Anything the address bar takes. Only the spelling is checked: the pods may be off right now. */
export function checkAddress(text: string): string | null {
  const r = expandUri(text, { localBase: 'http://localhost/', remoteBase: 'http://localhost/', home: 'http://localhost/' })
  return r.ok ? null : r.error
}

/** The home page: an address, but not "~", which stands for the home page itself. */
export const checkHome = (text: string) => (/^~(\/|$)/.test(text) ? '“~” stands for the home page itself. Enter another address.' : checkAddress(text))

/** A full web address. */
export function checkWebAddress(text: string): string | null {
  let ok = false
  try { ok = /^https?:\/\/[^/]/i.test(text) && !/[\s<>"]/.test(text) && !!new URL(text).hostname } catch { /* not an address */ }
  return ok ? null : `“${text}” is not a full web address (https://…)`
}

export const optional = (check: (text: string) => string | null) => (text: string) => (text ? check(text) : null)

export const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)
/** One address per line; the first bad one is named. */
export const checkEachLine = (text: string) => lines(text).map(checkWebAddress).find(Boolean) ?? null

export function checkPort(text: string): string | null {
  const n = Number(text)
  return /^\d+$/.test(text) && n >= 1025 && n <= 65535 ? null : 'Enter a port from 1025 to 65535'
}

export const checkName = (text: string) => (text ? null : 'Enter a name')
