/**
 * Carries a plan out. Rules it keeps:
 *  - every written file is read back and compared; only then it counts as copied
 *  - a move deletes at the source after everything was copied and verified, never earlier; one
 *    failure (or a cancel) means nothing is deleted
 *  - "replace" deletes extra files in the target after all copies are verified
 *  - permissions go first, so that a private file is never readable at the target in between; if they
 *    cannot be set, the file is not copied. Whoever controls the target folder keeps control
 *  - a group's list of people that moves along is named at its new address only after its copy was
 *    verified; if the target keeps another file there, the rules and what they protect are not copied,
 *    because the people in that file would get in
 *  - cancel stops between requests, so the outcome of every item is known
 *  - failures are collected, not thrown
 */
import { agentsOf, controllersFor, ensureControl, groupsOf, readOwnAcl, remapAcl, repointGroups, serializeAcl, writeAcl, type AclDoc, type RemapOptions } from './acl'
import type { PodSpace } from './pod'
import { countText } from './plan'
import { SpaceError, type Entry, type Failure, type FileBody, type Plan, type PlanItem, type Progress, type Result, type Space } from './types'
import { cleanUrl, isFolder, isInside, nameOf, parentOf, urlKey } from './url'

export interface RunOptions {
  signal?: AbortSignal
  onProgress?: (p: Progress) => void
  /** WebID that writes to the target; it always keeps control of copied permissions. */
  targetWebId?: string | null
  parallel?: number
}

const HAS_MEMBER = 'http://www.w3.org/2006/vcard/ns#hasMember'
const bare = (url: string) => urlKey(url.replace(/#.*$/, ''))
const msg = (e: unknown) => (e as Error)?.message ?? String(e)

export async function runPlan(plan: Plan, opts: RunOptions = {}): Promise<Result> {
  if (plan.problems.length) throw new Error(plan.problems[0])
  const { source, target, action } = plan
  const stopped = () => !!opts.signal?.aborted
  const r: Result = {
    action, ok: false, cancelled: false, copied: 0, foldersCreated: 0, verified: 0, skipped: 0, deleted: 0, permissions: 0,
    failures: [...plan.scanFailures], kept: [], notes: [...plan.warnings],
  }
  const fail = (url: string, step: Failure['step'], e: unknown) => { r.failures.push({ url, step, message: msg(e) }) }
  const progress: Progress = { phase: 'copy', done: 0, total: plan.items.length + plan.removals.length + (action === 'move' ? plan.items.length : 0), bytes: 0, current: '' }
  const tick = (current: string, phase: Progress['phase'], done = 0) => {
    progress.phase = phase
    progress.current = current
    progress.done += done
    opts.onProgress?.({ ...progress })
  }

  if (action === 'delete') {
    await removeAll(source, plan.removals)
    return finish()
  }

  // ---------- copy ----------
  const pods = source.kind === 'pod' && target.kind === 'pod' ? { from: source as PodSpace, to: target as PodSpace } : null
  const jobOf = (i: PlanItem) => plan.jobs.map((j) => ({ source: cleanUrl(j.source), target: cleanUrl(j.target!) })).find((j) => (isFolder(j.source) ? isInside(i.source, j.source) : i.source === j.source))!
  const remap = (i: PlanItem, aclFrom: string, aclTo: string): RemapOptions => {
    const j = jobOf(i)
    return { aclFrom, aclTo, from: i.source, to: i.target, rootFrom: j.source, rootTo: j.target }
  }
  /** Move: the rules set in the target, still naming groups at the source. */
  const withRules = new Map<PlanItem, { doc: AclDoc; aclTo: string }>()
  /** Move: group files that have to stay at the source, because their copy would list other people. */
  const stay = new Set<PlanItem>()
  let bySource: Map<string, PlanItem> | undefined
  const keptSame = new Map<PlanItem, Promise<boolean>>()
  const memberCache = new Map<PlanItem, Promise<[string, string][] | null>>()
  const controlCache = new Map<string, Promise<string[]>>()
  /** Who must keep control of a copied resource: whoever controls the folder it is put into. */
  const keepers = (i: PlanItem): Promise<string[]> => {
    const t = jobOf(i).target
    const folder = isFolder(t) && plan.items.some((x) => x.target === t && x.exists) ? t : parentOf(t) ?? t
    let p = controlCache.get(folder)
    if (!p) {
      p = controllersFor(pods!.to, folder).then((list) => {
        const all = [...new Set([...list, ...(opts.targetWebId ? [opts.targetWebId] : [])])]
        if (!all.length) throw new SpaceError('it is not known who controls the target, so copied permissions could lock everybody out')
        return all
      })
      controlCache.set(folder, p)
    }
    return p
  }
  /** Rules to copy for an item, or null if the source has none of its own. */
  const rulesFor = async (i: PlanItem, aclUrl?: string): Promise<{ doc: AclDoc; aclTo: string; previous: { text: string } | null } | null> => {
    if (!plan.withAcl || !pods || !aclUrl) return null
    const own = await readOwnAcl(pods.from, aclUrl)
    if (!own) return null
    const st = i.exists ? await pods.to.stat(i.target) : null
    const aclTo = st?.aclUrl ?? i.target + '.acl'
    let doc = remapAcl(pods.from.rdf, own.text, remap(i, aclUrl, aclTo))
    if (action === 'move') await checkGroups(doc)
    doc = ensureControl(doc, await keepers(i), i.container)
    const previous = i.exists ? await readOwnAcl(pods.to, aclTo) : null
    if (action === 'move') withRules.set(i, { doc, aclTo })
    return { doc, aclTo, previous }
  }
  const undoAcl = async (rules: { aclTo: string; previous: { text: string } | null }) => {
    if (rules.previous) await writeAcl(pods!.to, rules.aclTo, rules.previous.text)
    else await pods!.to.remove(rules.aclTo)
  }

  const verified = new Map<PlanItem, FileBody | null>()
  const lost = new Set<string>()
  const finals: (() => Promise<void>)[] = []
  const inLost = (url: string) => [...lost].some((f) => isInside(url, f))

  const files: PlanItem[] = []
  for (const i of plan.items) {
    if (stopped()) break
    if (i.do === 'blocked') {
      fail(i.target, i.container ? 'create folder' : 'write', new Error(i.reason ?? 'blocked'))
      tick(i.target, 'copy', 1)
      continue
    }
    if (i.do === 'skip') {
      r.skipped++
      tick(i.target, 'copy', 1)
      continue
    }
    if (!i.container) { files.push(i); continue }
    if (inLost(i.target)) { fail(i.target, 'create folder', new Error('the folder above it could not be created')); tick(i.target, 'copy', 1); continue }
    tick(i.target, 'copy')
    let created = false
    try {
      if (!i.exists) { await target.mkdir(i.target); created = true; r.foldersCreated++ }
      if (!(i.exists && plan.conflict === 'keep-target')) {
        const rules = await rulesFor(i, i.aclUrl).catch((e) => { throw Object.assign(new Error(msg(e)), { step: 'permissions' }) })
        if (rules && created) {
          // Private while it is being filled; the copied rules may not even allow writing.
          const locked = ensureControl({ rows: [], other: [] }, await keepers(i), true)
          await writeAcl(pods!.to, rules.aclTo, serializeAcl(pods!.to.rdf, locked, rules.aclTo, i.target)).catch((e) => { throw Object.assign(new Error(msg(e)), { step: 'permissions' }) })
        }
        if (rules) {
          finals.push(async () => {
            tick(i.target, 'permissions')
            try {
              await writeAcl(pods!.to, rules.aclTo, serializeAcl(pods!.to.rdf, rules.doc, rules.aclTo, i.target))
              r.permissions++
            } catch (e) {
              verified.delete(i)
              fail(i.target, 'permissions', new Error(msg(e) + (created ? '. For now only the owner of the target can open this folder' : '')))
            }
          })
        }
        await copyMeta(i, i.metaUrl)
      }
      if (created && !(await target.stat(i.target))) throw Object.assign(new Error('the new folder is not there'), { step: 'verify' })
      verified.set(i, null)
    } catch (e) {
      lost.add(i.target)
      fail(i.target, (e as any).step ?? 'create folder', e)
      if (created) {
        await target.remove(i.target).then(() => { r.foldersCreated-- }).catch(() => {})
      }
    }
    tick(i.target, 'copy', 1)
  }

  await pool(files, opts.parallel ?? 4, async (i) => {
    if (inLost(i.target)) fail(i.target, 'write', new Error('its folder could not be created'))
    else await copyFile(i)
    tick(i.target, 'copy', 1)
  })
  // Final folder permissions, innermost first; also after a cancel, so that no folder stays half set up.
  for (const f of finals.reverse()) await f()

  if (action === 'move' && !stopped() && !r.failures.length) await moveGroups()

  const complete = !stopped() && !r.failures.length
  if (action === 'move') {
    if (complete) {
      const left = plan.items.filter((i) => i.do === 'skip' || stay.has(i))
      left.forEach((i) => r.kept.push({ url: i.source, reason: stay.has(i) ? 'permissions still name this group; its copy would list other people' : `not copied: ${i.reason}` }))
      const gone = plan.items.filter((i) => verified.has(i) && !stay.has(i) && !(i.container && left.some((l) => isInside(l.source, i.source))))
      await noteMovedPeople(new Map(gone.filter((i) => !i.container).map((i) => [bare(i.source), i])))
      progress.total -= plan.items.length - gone.length
      await removeAll(source, gone.map((i) => ({ url: i.source, container: i.container, etag: verified.get(i)?.etag, aclUrl: verified.get(i)?.aclUrl ?? i.aclUrl })))
    } else {
      plan.items.forEach((i) => { if (!i.container) r.kept.push({ url: i.source, reason: stopped() ? 'cancelled' : 'not everything could be copied' }) })
      r.notes.push('Nothing was deleted at the source.')
    }
  }
  if (plan.removals.length) {
    if (complete && !r.failures.length) await removeAll(target, plan.removals)
    else r.notes.push(`${countText(plan.removals.filter((e) => !e.container).length, plan.removals.filter((e) => e.container).length)} that only the target has were not deleted, because not everything was copied.`)
  }
  return finish()

  // ---------- move: groups whose list of people moves along ----------
  function planned(url: string): PlanItem | undefined {
    bySource ??= new Map(plan.items.filter((i) => !i.container).map((i) => [bare(i.source), i]))
    return bySource.get(bare(url))
  }

  /** The target keeps its own file: is it the same one? */
  function sameKept(i: PlanItem): Promise<boolean> {
    let p = keptSame.get(i)
    if (!p) {
      p = target.stat(i.target).then(async (st) => !!st && !st.container && sameContent(await source.read(i.source), await target.read(i.target), i)).catch(() => false)
      keptSame.set(i, p)
    }
    return p
  }

  /**
   * The people a group file lists, read at its old and at its new address. They differ where the file
   * uses relative addresses, because it is copied as it is. null = cannot be told.
   */
  function members(i: PlanItem): Promise<[string, string][] | null> {
    let p = memberCache.get(i)
    if (!p) {
      p = source.read(i.source).then((f) => {
        if (!/turtle|n-triples|n3/.test(mime(f.type))) return null
        const read = (base: string) => {
          const g = pods!.from.rdf.graph()
          pods!.from.rdf.parse(new TextDecoder().decode(f.bytes), g, base, 'text/turtle')
          return g.statements.filter((s: any) => s.predicate.value === HAS_MEMBER && s.object.termType === 'NamedNode').map((s: any) => s.object.value as string) as string[]
        }
        const [then, now] = [read(i.source), read(i.target)]
        return then.length === now.length ? then.map((m, k): [string, string] => [m, now[k]]) : null
      }).catch(() => null)
      memberCache.set(i, p)
    }
    return p
  }

  /** Refuses rules whose people are listed in a file that the target has with other content. */
  async function checkGroups(doc: AclDoc) {
    for (const g of groupsOf(doc)) {
      const item = planned(g)
      if (!item) continue
      const named = [item]
      for (const [then, now] of (await members(item)) ?? []) {
        const card = then === now ? undefined : planned(then)
        if (card) named.push(card)
      }
      for (const i of named) {
        if (i.do === 'skip' && !(await sameKept(i))) throw new SpaceError(`they name people or groups in ${nameOf(i.source)}, and the target already has another file there (${i.target})`)
      }
    }
  }

  /**
   * Before the source goes: rules that name a group file of this move get its new address, but only
   * if the copies of that file and of the cards it names are verified. Otherwise the group stays at
   * the source, file included. If this fails, nothing is deleted, and the old addresses keep working.
   */
  async function moveGroups() {
    const there = async (i?: PlanItem) => !!i && (verified.has(i) || (i.do === 'skip' && (await sameKept(i))))
    for (const [i, rules] of withRules) {
      const to = new Map<string, string>()
      for (const g of groupsOf(rules.doc)) {
        if (stopped()) return
        const item = planned(g)
        if (!item) {
          if (plan.jobs.some((j) => isFolder(j.source) && isInside(g, j.source))) r.notes.push(`The permissions of ${i.target} still name the group ${g} at its old address, because that file was not moved.`)
          continue
        }
        const list = await members(item)
        let ok = !!list && (await there(item))
        for (const [then, now] of list ?? []) {
          const card = then === now ? null : planned(then)
          if (card !== null && !(card && bare(card.target) === bare(now) && (await there(card)))) ok = false
        }
        if (ok) to.set(g, item.target + (/#.*$/.exec(g)?.[0] ?? ''))
        else {
          stay.add(item)
          r.notes.push(`The permissions of ${i.target} still name the group ${g} at its old address, because its list would mean other people at the new one. That file stays at the source.`)
        }
      }
      if (!to.size) continue
      tick(i.target, 'permissions')
      try { await writeAcl(pods!.to, rules.aclTo, serializeAcl(pods!.to.rdf, repointGroups(pods!.to.rdf, rules.doc, to), rules.aclTo, i.target)) } catch (e) { fail(i.target, 'permissions', e) }
    }
  }

  /**
   * Cards of people that move: rules and groups keep naming the old address, which is gone then. That
   * address is who the person is, so it is not changed silently, but it has to be said.
   */
  async function noteMovedPeople(gone: Map<string, PlanItem>) {
    const named = new Map<string, Set<string>>()
    const add = (person: string, where: string) => { if (gone.has(bare(person))) named.set(person, (named.get(person) ?? new Set()).add(where)) }
    for (const [i, rules] of withRules) {
      agentsOf(rules.doc).filter((p) => bare(p) !== bare(rules.aclTo)).forEach((p) => add(p, i.target))
      for (const g of groupsOf(rules.doc)) {
        const item = planned(g)
        // Relative addresses moved along with the group; only full ones still name the old card.
        if (item) for (const [then, now] of (await members(item)) ?? []) if (then === now) add(then, item.target)
      }
    }
    for (const [person, where] of named) {
      const [first, ...more] = where
      r.notes.push(`${person} was moved to ${gone.get(bare(person))!.target}, but the permissions of ${first}${more.length ? ` and ${more.length} more` : ''} still name the old address. This person loses access there until you enter the new address.`)
    }
  }

  async function copyFile(i: PlanItem) {
    tick(i.target, 'copy')
    let src: FileBody
    try { src = await source.read(i.source) } catch (e) { return fail(i.source, 'read', e) }

    let rules: Awaited<ReturnType<typeof rulesFor>> = null
    let aclFirst = false
    try {
      rules = await rulesFor(i, src.aclUrl)
      if (rules) {
        const text = serializeAcl(pods!.to.rdf, rules.doc, rules.aclTo, i.target)
        try {
          await writeAcl(pods!.to, rules.aclTo, text)
          aclFirst = true
        } catch (e) {
          // Some servers want the file first. No permission at all is final.
          if (i.exists || [401, 403].includes((e as SpaceError).status ?? 0)) throw e
        }
      }
    } catch (e) { return fail(i.target, 'permissions', e) }

    const type = src.type || 'application/octet-stream'
    try {
      await target.write(i.target, src.bytes, i.exists ? { type, etag: i.targetEtag } : { type, create: true })
    } catch (e) {
      if (rules && aclFirst) await undoAcl(rules).catch((e2) => fail(i.target, 'permissions', e2))
      return fail(i.target, 'write', e)
    }
    if (rules && !aclFirst) {
      try { await writeAcl(pods!.to, rules.aclTo, serializeAcl(pods!.to.rdf, rules.doc, rules.aclTo, i.target)) } catch (e) {
        // Better no copy than a private file that others can read.
        const removed = await target.remove(i.target).then(() => true, () => false)
        return fail(i.target, 'permissions', new Error(msg(e) + (removed ? '. The copy was removed again' : '. The copy is there with the permissions of its folder')))
      }
    }
    if (rules) r.permissions++
    r.copied++
    progress.bytes += src.bytes.length

    try {
      const back = await target.read(i.target)
      if (!sameContent(src, back, i)) throw new Error('the copy differs from the original')
      if (mime(back.type) !== mime(src.type) && src.type && target.kind === 'pod') r.notes.push(`${i.target} is now ${mime(back.type) || 'of unknown type'}; it was ${mime(src.type)}.`)
    } catch (e) { return fail(i.target, 'verify', e) }
    if (!(await copyMeta(i, src.metaUrl))) return
    r.verified++
    verified.set(i, src)
    noteOldLinks(i, src)
  }

  /** Descriptions (.meta) that hold more than what the server writes itself. */
  async function copyMeta(i: PlanItem, metaUrl?: string): Promise<boolean> {
    if (!pods || !metaUrl) return true
    const { rdf } = pods.from
    try {
      const res = await pods.from.fetch(metaUrl, { headers: { accept: 'text/turtle' }, cache: 'no-store' })
      if (res.status === 404 || res.status === 410) return true
      if (!res.ok) throw new Error(`cannot be read (${res.status})`)
      const g = rdf.graph()
      rdf.parse(await res.text(), g, metaUrl, 'text/turtle')
      const managed = /^http:\/\/www\.w3\.org\/ns\/(ldp#|posix\/stat#|ma-ont#format)|^http:\/\/purl\.org\/dc\/terms\/modified$/
      const own = g.statements.filter((s: any) => !managed.test(s.predicate.value) && !(s.predicate.value.endsWith('#type') && /\/ns\/(ldp#|pim\/space#|iana\/media-types\/)/.test(s.object.value)))
      if (!own.length) return true
      const metaTo = i.target + '.meta'
      const out = rdf.graph()
      const move = (n: any) => (n.termType === 'NamedNode' && (n.value === i.source || n.value.startsWith(i.source + '#')) ? rdf.sym(i.target + n.value.slice(i.source.length)) : n)
      own.forEach((s: any) => out.add(move(s.subject), s.predicate, move(s.object)))
      await target.write(metaTo, new TextEncoder().encode(rdf.serialize(null, out, metaTo, 'text/turtle')), { type: 'text/turtle' })
      return true
    } catch (e) {
      fail(i.target, 'metadata', new Error(`its description (.meta) was not copied: ${msg(e)}`))
      return false
    }
  }

  function sameContent(a: FileBody, b: FileBody, i: PlanItem): boolean {
    if (a.bytes.length === b.bytes.length && a.bytes.every((x, k) => x === b.bytes[k])) return true
    // Some servers rewrite RDF; the statements have to be the same then.
    if (!pods || !/turtle|n-triples|n3/.test(mime(a.type)) || !/turtle|n-triples|n3/.test(mime(b.type))) return false
    try {
      const { rdf } = pods.from
      const facts = (f: FileBody, base: string) => {
        const g = rdf.graph()
        rdf.parse(new TextDecoder().decode(f.bytes), g, base, 'text/turtle')
        return g.statements.map((s: any) => [s.subject, s.predicate, s.object].map((n: any) => (n.termType === 'BlankNode' ? '_:' : n.toNT())).join(' ')).sort().join('\n')
      }
      return facts(a, i.target) === facts(b, i.target)
    } catch { return false }
  }

  function noteOldLinks(i: PlanItem, src: FileBody) {
    if (action !== 'move' || !/^(text\/|application\/(ld\+json|json|xhtml|n-|trig))/.test(mime(src.type))) return
    if (new TextDecoder().decode(src.bytes).includes(jobOf(i).source)) r.notes.push(`${i.target} contains links to the old address.`)
  }

  // ---------- delete ----------
  async function removeAll(space: Space, entries: (Entry & { etag?: string; aclUrl?: string })[]) {
    const removeOne = async (e: Entry & { etag?: string; aclUrl?: string }) => {
      tick(e.url, 'delete')
      try {
        // The permission file has to be known before the resource is gone. Not every server deletes
        // it too, and a new file of the same name would get the old permissions.
        let aclUrl = e.aclUrl
        if (!aclUrl && space.kind === 'pod') aclUrl = (await space.stat(e.url))?.aclUrl
        // Without Control it cannot be seen, and then it cannot be deleted either.
        const hasAcl = !!aclUrl && !!(await space.stat(aclUrl).catch(() => null))
        if (e.container) {
          const l = await space.list(e.url)
          if (l?.storageRoot) throw new Error('this is the root of a pod')
          if (l && (l.entries.length || l.foreign.length)) throw new Error(`the folder is not empty (${countText(l.entries.filter((x) => !x.container).length, l.entries.filter((x) => x.container).length)} left)`)
        }
        await space.remove(e.url, e.etag)
        r.deleted++
        if (hasAcl) {
          try { await space.remove(aclUrl!) } catch (err) {
            // Most servers delete it together with the resource, and some answer oddly when it is gone.
            if (await space.stat(aclUrl!).catch(() => null)) fail(aclUrl!, 'delete', new Error(`the permission file is still there: ${msg(err)}`))
          }
        }
      } catch (err) { fail(e.url, 'delete', err) }
      tick(e.url, 'delete', 1)
    }
    await pool(entries.filter((e) => !e.container), opts.parallel ?? 4, removeOne)
    // Innermost folders first.
    for (const e of entries.filter((x) => x.container).sort((a, b) => b.url.length - a.url.length)) {
      if (stopped()) break
      await removeOne(e)
    }
  }

  async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
    let next = 0
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length && !stopped()) await fn(items[next++])
    }))
  }

  function finish(): Result {
    r.cancelled = stopped() && progress.done < progress.total
    r.ok = !r.cancelled && !r.failures.length
    tick('', 'done')
    return r
  }
}

const mime = (t?: string) => (t ?? '').split(';')[0].trim().toLowerCase()

