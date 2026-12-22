/**
 * Web Access Control documents: reading the rules that apply to a resource, editing them as rows,
 * carrying them over to another address, and the guard that somebody keeps control.
 */
import { isFolder, parentOf, sameUrl } from './url'
import { describeStatus, type PodSpace } from './pod'
import { SpaceError } from './types'

export const ACL = 'http://www.w3.org/ns/auth/acl#'
const FOAF_AGENT = 'http://xmlns.com/foaf/0.1/Agent'
const AUTHENTICATED = ACL + 'AuthenticatedAgent'
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'

export type Mode = 'Read' | 'Append' | 'Write' | 'Control'
export const MODES: Mode[] = ['Read', 'Append', 'Write', 'Control']
export type Who = 'public' | 'authenticated' | 'agent' | 'group'

/** One line of the permission table. */
export interface AclRow {
  who: Who
  /** WebID or group address; empty for public and authenticated. */
  id: string
  modes: Mode[]
  /** Applies to the resource itself. */
  self: boolean
  /** Folders: applies to everything inside that has no permissions of its own. */
  contents: boolean
}

export interface AclDoc {
  rows: AclRow[]
  /** Rules this editor cannot express (origins, delegation, …), kept as they are. Turtle statements. */
  other: any[]
}

export interface EffectiveAcl {
  resource: string
  /** Where the resource's own permission file is or would be. */
  aclUrl: string
  own: boolean
  /** The folder the rules come from when the resource has none of its own. */
  inheritedFrom: string | null
  etag?: string
  text: string
  doc: AclDoc
}

const SIMPLE = new Set([RDF_TYPE, ...['agent', 'agentClass', 'agentGroup', 'accessTo', 'default', 'defaultForNew', 'mode'].map((x) => ACL + x)])

function parseGraph(rdf: any, text: string, base: string): any {
  const g = rdf.graph()
  rdf.parse(text, g, base, 'text/turtle')
  return g
}

/** The rules of `resource` in an ACL document. */
export function parseAcl(rdf: any, text: string, aclUrl: string, resource: string): AclDoc {
  const g = parseGraph(rdf, text, aclUrl)
  const rows: AclRow[] = []
  const other: any[] = []
  const subjects = new Map<string, any>()
  for (const s of g.statements) subjects.set(s.subject.toNT(), s.subject)
  for (const subject of subjects.values()) {
    const sts: any[] = g.statementsMatching(subject)
    const vals = (p: string) => sts.filter((s) => s.predicate.value === ACL + p).map((s) => s.object.value as string)
    const classes = vals('agentClass')
    const modes = vals('mode')
    const targets = [...vals('accessTo'), ...vals('default'), ...vals('defaultForNew')]
    const simple = sts.every((s) => SIMPLE.has(s.predicate.value))
      && sts.some((s) => s.predicate.value === RDF_TYPE && s.object.value === ACL + 'Authorization')
      && classes.every((c) => c === FOAF_AGENT || c === AUTHENTICATED)
      && modes.every((m) => MODES.some((k) => ACL + k === m))
      && targets.every((t) => sameUrl(t, resource))
    if (!simple) { other.push(...sts); continue }
    const self = vals('accessTo').length > 0
    const contents = vals('default').length + vals('defaultForNew').length > 0
    const m = MODES.filter((k) => modes.includes(ACL + k))
    if (!m.length || (!self && !contents)) continue
    const add = (who: Who, id: string) => rows.push({ who, id, modes: m, self, contents })
    if (classes.includes(FOAF_AGENT)) add('public', '')
    if (classes.includes(AUTHENTICATED)) add('authenticated', '')
    vals('agent').forEach((id) => add('agent', id))
    vals('agentGroup').forEach((id) => add('group', id))
  }
  return { rows: mergeRows(rows), other }
}

/** One row per (who, scope), or one combined row when folder and contents have the same modes. */
export function mergeRows(rows: AclRow[]): AclRow[] {
  const by = new Map<string, { who: Who; id: string; self: Set<Mode>; contents: Set<Mode> }>()
  for (const r of rows) {
    const k = r.who + ' ' + r.id
    const e = by.get(k) ?? { who: r.who, id: r.id, self: new Set<Mode>(), contents: new Set<Mode>() }
    by.set(k, e)
    for (const m of r.modes) {
      if (r.self) e.self.add(m)
      if (r.contents) e.contents.add(m)
    }
  }
  const out: AclRow[] = []
  for (const e of by.values()) {
    const self = MODES.filter((m) => e.self.has(m))
    const contents = MODES.filter((m) => e.contents.has(m))
    if (self.join() === contents.join()) out.push({ who: e.who, id: e.id, modes: self, self: true, contents: true })
    else {
      if (self.length) out.push({ who: e.who, id: e.id, modes: self, self: true, contents: false })
      if (contents.length) out.push({ who: e.who, id: e.id, modes: contents, self: false, contents: true })
    }
  }
  const rank: Who[] = ['agent', 'group', 'authenticated', 'public']
  return out.sort((a, b) => rank.indexOf(a.who) - rank.indexOf(b.who))
}

export function serializeAcl(rdf: any, doc: AclDoc, aclUrl: string, resource: string): string {
  const g = rdf.graph()
  const used = new Set<string>()
  for (const s of doc.other) {
    g.add(s.subject, s.predicate, s.object)
    used.add(s.subject.value)
  }
  const A = (x: string) => rdf.sym(ACL + x)
  let n = 0
  for (const r of doc.rows) {
    if (!r.modes.length || (!r.self && !r.contents)) continue
    const base = r.who === 'agent' && r.modes.includes('Control') ? 'owner' : r.who
    let frag = base
    while (used.has(`${aclUrl}#${frag}`)) frag = `${base}-${++n}`
    used.add(`${aclUrl}#${frag}`)
    const s = rdf.sym(`${aclUrl}#${frag}`)
    g.add(s, rdf.sym(RDF_TYPE), A('Authorization'))
    if (r.who === 'public') g.add(s, A('agentClass'), rdf.sym(FOAF_AGENT))
    else if (r.who === 'authenticated') g.add(s, A('agentClass'), rdf.sym(AUTHENTICATED))
    else g.add(s, A(r.who === 'group' ? 'agentGroup' : 'agent'), rdf.sym(r.id))
    if (r.self) g.add(s, A('accessTo'), rdf.sym(resource))
    if (r.contents && isFolder(resource)) g.add(s, A('default'), rdf.sym(resource))
    for (const m of r.modes) g.add(s, A('mode'), A(m))
  }
  return rdf.serialize(null, g, aclUrl, 'text/turtle')
}

/** WebIDs that keep full control through a direct rule (for folders: of the folder and of its contents). */
export function controllers(doc: AclDoc, folder: boolean): string[] {
  const agents = new Set(doc.rows.filter((r) => r.who === 'agent').map((r) => r.id))
  const has = (id: string, scope: 'self' | 'contents') => doc.rows.some((r) => r.who === 'agent' && r.id === id && r[scope] && r.modes.includes('Control'))
  return [...agents].filter((id) => has(id, 'self') && (!folder || has(id, 'contents')))
}

export function ensureControl(doc: AclDoc, webIds: string[], folder: boolean): AclDoc {
  const missing = webIds.filter((w) => !controllers(doc, folder).includes(w))
  if (!missing.length) return doc
  const extra = missing.map((id): AclRow => ({ who: 'agent', id, modes: ['Read', 'Write', 'Control'], self: true, contents: folder }))
  return { rows: mergeRows([...doc.rows, ...extra]), other: doc.other }
}

/** Reasons why saving these rows would lock somebody out. Empty = fine. */
export function lockoutProblems(next: AclDoc, opts: { folder: boolean; me: string | null; owners: string[]; before: AclDoc }): string[] {
  const problems: string[] = []
  const after = controllers(next, opts.folder)
  const what = opts.folder ? 'this folder and its contents' : 'this file'
  if (!after.length) problems.push(`Nobody would keep control of ${what}. At least one person needs the Control permission.`)
  for (const o of new Set(opts.owners)) {
    if (!after.includes(o)) problems.push(`The owner ${o} would lose control of ${what}.`)
  }
  if (opts.me && !opts.owners.includes(opts.me) && !after.includes(opts.me)) {
    // Control through a group or "everyone logged in" is fine as long as that rule stays.
    const indirect = (d: AclDoc) => d.rows.filter((r) => r.who !== 'agent' && r.modes.includes('Control')).map((r) => [r.who, r.id, r.self, r.contents].join(' ')).sort().join('\n')
    const direct = controllers(opts.before, opts.folder).includes(opts.me)
    if (direct || !indirect(opts.before) || indirect(opts.before) !== indirect(next)) problems.push(`You (${opts.me}) would lose control of ${what}.`)
  }
  for (const r of next.rows) {
    if (r.who === 'agent' || r.who === 'group') {
      let ok = false
      try { ok = /^https?:$/.test(new URL(r.id).protocol) && !/[\s<>"]/.test(r.id) } catch { /* not a URL */ }
      if (!ok) problems.push(`"${r.id}" is not a web address.`)
    }
  }
  return problems
}

export interface RemapOptions {
  aclFrom: string
  aclTo: string
  from: string
  to: string
  rootFrom: string
  rootTo: string
}

/** Who may do something: these addresses never change just because a permission file moves. */
const PEOPLE = new Set([ACL + 'agent', ACL + 'agentClass', ACL + 'origin', 'http://www.w3.org/2006/vcard/ns#hasMember'])
const PLACES = new Set([ACL + 'accessTo', ACL + 'default', ACL + 'defaultForNew'])

/**
 * The same rules for a resource at another address. Works on statements, not on text: relative
 * addresses of people and groups keep pointing at the source pod, only the resource itself is
 * renamed. A group whose file moves along is renamed later (repointGroups), once its copy is verified:
 * until then, and if it is not moved, the target address may hold somebody else's list of people.
 */
export function remapAcl(rdf: any, text: string, o: RemapOptions): AclDoc {
  const g = parseGraph(rdf, text, o.aclFrom)
  const out = rdf.graph()
  const own = (n: any) => {
    if (n.termType !== 'NamedNode') return n
    if (n.value === o.aclFrom || n.value.startsWith(o.aclFrom + '#')) return rdf.sym(o.aclTo + n.value.slice(o.aclFrom.length))
    return n
  }
  const located = (n: any) => {
    if (n.termType !== 'NamedNode') return n
    if (sameUrl(n.value, o.from)) return rdf.sym(o.to)
    return isFolder(o.rootFrom) && n.value.startsWith(o.rootFrom) ? rdf.sym(o.rootTo + n.value.slice(o.rootFrom.length)) : n
  }
  for (const s of g.statements) {
    const p: string = s.predicate.value
    out.add(own(s.subject), s.predicate, PLACES.has(p) ? located(s.object) : PEOPLE.has(p) ? s.object : own(s.object))
  }
  return parseAcl(rdf, rdf.serialize(null, out, o.aclTo, 'text/turtle'), o.aclTo, o.to)
}

/** Addresses of all groups in the rules, also in rules the editor cannot express. */
export function groupsOf(doc: AclDoc): string[] {
  const other = doc.other.filter((s) => s.predicate.value === ACL + 'agentGroup').map((s) => s.object.value as string)
  return [...new Set([...doc.rows.filter((r) => r.who === 'group').map((r) => r.id), ...other])]
}

/** Addresses of all people in the rules, also in rules the editor cannot express. */
export function agentsOf(doc: AclDoc): string[] {
  const other = doc.other.filter((s) => s.predicate.value === ACL + 'agent').map((s) => s.object.value as string)
  return [...new Set([...doc.rows.filter((r) => r.who === 'agent').map((r) => r.id), ...other])]
}

/** The same rules with other addresses for some groups. */
export function repointGroups(rdf: any, doc: AclDoc, to: Map<string, string>): AclDoc {
  return {
    rows: mergeRows(doc.rows.map((r) => (r.who === 'group' ? { ...r, id: to.get(r.id) ?? r.id } : r))),
    other: doc.other.map((s) => (s.predicate.value === ACL + 'agentGroup' && to.has(s.object.value) ? rdf.st(s.subject, s.predicate, rdf.sym(to.get(s.object.value)!)) : s)),
  }
}

/** The resource's own permission file, or null if it has none. */
export async function readOwnAcl(space: PodSpace, aclUrl: string): Promise<{ text: string; etag?: string } | null> {
  const res = await space.fetch(aclUrl, { headers: { accept: 'text/turtle' }, cache: 'no-store' })
  if (res.status === 404 || res.status === 410) return null
  if (!res.ok) throw new SpaceError(`permissions cannot be read: ${describeStatus(res.status)}`, res.status)
  return { text: await res.text(), etag: res.headers.get('etag') ?? undefined }
}

export async function writeAcl(space: PodSpace, aclUrl: string, text: string, opts: { create?: boolean; etag?: string } = {}): Promise<void> {
  try {
    await space.write(aclUrl, new TextEncoder().encode(text), { type: 'text/turtle', ...opts })
  } catch (e) {
    throw new SpaceError(`permissions cannot be written: ${(e as Error).message}`, (e as SpaceError).status)
  }
}

/** The rules that apply to a resource now: its own, or those of the nearest folder above that has some. */
export async function effectiveAcl(space: PodSpace, resource: string): Promise<EffectiveAcl> {
  const st = await space.stat(resource)
  if (!st) throw new SpaceError(describeStatus(404), 404)
  if (!st.aclUrl) throw new SpaceError('this server does not offer Web Access Control for it')
  const own = await readOwnAcl(space, st.aclUrl)
  if (own) return { resource, aclUrl: st.aclUrl, own: true, inheritedFrom: null, etag: own.etag, text: own.text, doc: parseAcl(space.rdf, own.text, st.aclUrl, resource) }
  const up = await inheritedRules(space, resource)
  if (!up) throw new SpaceError('no permission file found, neither here nor in the folders above')
  // Only rules for the contents of the folder above apply here.
  const rows = mergeRows(up.doc.rows.filter((r) => r.contents).map((r) => ({ ...r, self: true, contents: isFolder(resource) })))
  return { resource, aclUrl: st.aclUrl, own: false, inheritedFrom: up.folder, text: up.text, doc: { rows, other: [] } }
}

export async function inheritedRules(space: PodSpace, resource: string): Promise<{ folder: string; text: string; doc: AclDoc } | null> {
  for (let folder = parentOf(resource); folder; folder = parentOf(folder)) {
    const st = await space.stat(folder)
    if (!st?.aclUrl) continue
    const acl = await readOwnAcl(space, st.aclUrl)
    if (acl) return { folder, text: acl.text, doc: parseAcl(space.rdf, acl.text, st.aclUrl, folder) }
  }
  return null
}

/** WebIDs that control new resources in `folder` (which may not exist yet: then the nearest one above). */
export async function controllersFor(space: PodSpace, folder: string): Promise<string[]> {
  let f: string | null = folder
  while (f) {
    const st = await space.stat(f)
    if (st) {
      const doc = (await effectiveAcl(space, f)).doc
      return doc.rows.filter((r) => r.who === 'agent' && r.contents && r.modes.includes('Control')).map((r) => r.id)
    }
    f = parentOf(f)
  }
  return []
}

/**
 * Saves edited rules and reads them back. Refuses when somebody would be locked out, and when the
 * file changed since it was loaded.
 */
export async function saveAcl(space: PodSpace, eff: EffectiveAcl, next: AclDoc, who: { me: string | null; owners: string[] }): Promise<EffectiveAcl> {
  const folder = isFolder(eff.resource)
  const problems = lockoutProblems(next, { folder, ...who, before: eff.doc })
  if (problems.length) throw new SpaceError(problems.join(' '))
  await writeAcl(space, eff.aclUrl, serializeAcl(space.rdf, next, eff.aclUrl, eff.resource), eff.own ? { etag: eff.etag } : { create: true })
  const now = await effectiveAcl(space, eff.resource)
  const left = lockoutProblems(now.doc, { folder, ...who, before: now.doc })
  if (!now.own || left.length) throw new SpaceError(`The server did not store the permissions as sent. ${left.join(' ')}`)
  return now
}

/** Drops the resource's own rules so that the folder above decides again. */
export async function removeOwnAcl(space: PodSpace, eff: EffectiveAcl, who: { me: string | null; owners: string[] }): Promise<EffectiveAcl> {
  const st = await space.stat(eff.resource)
  if (st?.storageRoot || !parentOf(eff.resource)) throw new SpaceError('This is the root of a pod. Its permissions can be changed, not removed.')
  const up = await inheritedRules(space, eff.resource)
  if (!up) throw new SpaceError('No folder above has permissions, so nobody would have access.')
  const folder = isFolder(eff.resource)
  const rows = mergeRows(up.doc.rows.filter((r) => r.contents).map((r) => ({ ...r, self: true, contents: folder })))
  const problems = lockoutProblems({ rows, other: [] }, { folder, ...who, before: eff.doc })
  if (problems.length) throw new SpaceError(problems.join(' '))
  await space.remove(eff.aclUrl, eff.etag)
  return effectiveAcl(space, eff.resource)
}

