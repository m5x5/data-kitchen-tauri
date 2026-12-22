/** Who can read a folder, and who an access rule lets in (Web Access Control). */
import { parseLinks } from 'zeroth-pod/src/crawl.ts'
import { NS, parse } from 'zeroth-pod/src/rdf.ts'
import { readOnly, type Fetch } from './guard'

/** Everybody but the owner. `unknown`: the rules could not be read, so nothing can be promised. */
export interface Readers {
  everyone: boolean
  loggedIn: boolean
  others: Set<string>
  unknown: boolean
}

const nobody = (): Readers => ({ everyone: false, loggedIn: false, others: new Set(), unknown: false })
export const anyone = (r: Readers) => r.everyone || r.loggedIn || r.others.size > 0 || r.unknown

export function whoText(r: Readers): string {
  if (r.everyone) return 'everyone'
  if (r.loggedIn) return 'everyone with a WebID'
  if (r.others.size) return `${r.others.size} other ${r.others.size === 1 ? 'person or group' : 'people or groups'}`
  return r.unknown ? 'possibly others (its access rules could not be read)' : 'only you'
}

const merge = (a: Readers, b: Readers) => {
  a.everyone ||= b.everyone
  a.loggedIn ||= b.loggedIn
  a.unknown ||= b.unknown
  b.others.forEach((o) => a.others.add(o))
}

/** What an ACL document grants. `inherited`: only what it hands down to things below. */
export function readersIn(text: string, acl: string, owner: string, inherited = false): Readers {
  const out = nobody()
  const rules = new Map<string, [string, string][]>()
  try {
    for (const q of parse(text, acl)) {
      if (!q.predicate.value.startsWith(NS.acl)) continue
      const list = rules.get(q.subject.value) ?? []
      list.push([q.predicate.value.slice(NS.acl.length), q.object.value])
      rules.set(q.subject.value, list)
    }
  } catch { return { ...out, unknown: true } }
  let understood = false
  for (const rule of rules.values()) {
    const all = (p: string) => rule.filter(([k]) => k === p).map(([, v]) => v)
    const modes = all('mode')
    if (modes.length) understood = true
    // Whoever has Control can give themselves Read.
    if (!modes.some((m) => m === `${NS.acl}Read` || m === `${NS.acl}Control`)) continue
    if (inherited && !all('default').length) continue
    for (const c of all('agentClass')) {
      if (c === `${NS.acl}AuthenticatedAgent`) out.loggedIn = true
      else out.everyone = true
    }
    for (const a of [...all('agent'), ...all('agentGroup')]) if (a !== owner) out.others.add(a)
  }
  if (!understood) out.unknown = true
  return out
}

/** `found`: does the folder exist; `own`: its own rules, if it has some. */
async function rulesOf(folder: string, read: Fetch, owner: string, inherited: boolean): Promise<{ found: boolean; own?: Readers }> {
  const head = await read(folder, { method: 'HEAD' })
  if (head.status === 404 || head.status === 410) return { found: false }
  const link = parseLinks(head.headers.get('link')).find((l) => l.rel.includes('acl'))
  if (!head.ok || !link) return { found: true, own: { ...nobody(), unknown: true } }
  const acl = new URL(link.href, folder).href
  const r = await read(acl, { headers: { accept: 'text/turtle' } })
  if (r.status === 404 || r.status === 410) return { found: true }
  return { found: true, own: r.ok ? readersIn(await r.text(), acl, owner, inherited) : { ...nobody(), unknown: true } }
}

/**
 * Who could read new files in `folder`: its own rules, or those of the nearest folder above that has
 * some. `below`: folders inside it that the copy also writes to and that may exist with own rules.
 */
export async function readersOf(folder: string, below: string[], session: Fetch, owner: string, signal: AbortSignal): Promise<{ readers: Readers; exists: boolean }> {
  const read = readOnly(new URL('/', folder).href, session, signal)
  const out = nobody()
  let exists = false
  try {
    let at = folder
    for (;;) {
      const { found, own } = await rulesOf(at, read, owner, at !== folder)
      if (at === folder) exists = found
      if (own) { merge(out, own); break }
      const up = new URL('..', at).href
      if (up === at) { out.unknown = true; break }
      at = up
    }
    if (exists) {
      const missing: string[] = []
      for (const f of below) {
        if (missing.some((m) => f.startsWith(m))) continue
        const { found, own } = await rulesOf(f, read, owner, false)
        if (!found) missing.push(f)
        if (own) merge(out, own)
      }
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    out.unknown = true
    exists = true
  }
  return { readers: out, exists }
}
