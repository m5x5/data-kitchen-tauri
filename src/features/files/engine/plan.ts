/** Looks at source and target and works out what copy, move or delete would do. Changes nothing. */
import { cleanUrl, displayUrl, isAuxiliary, isFolder, isInside, nameOf, parentOf, sameUrl, segmentOf, urlKey } from './url'
import { CancelledError, type Action, type ConflictMode, type Entry, type Job, type Plan, type PlanItem, type Space } from './types'

export interface PlanRequest {
  action: Action
  jobs: Job[]
  source: Space
  target?: Space
  conflict?: ConflictMode
  withAcl?: boolean
  /** Known pod roots; never deleted, moved or replaced, and neither is a folder that contains one. */
  protectedRoots?: string[]
  signal?: AbortSignal
  onProgress?: (looked: number) => void
}

/** Settles what the user typed: which resource is meant (folder or file) and where exactly it goes. */
export async function resolveJob(source: Space, sourceUrl: string, target?: string): Promise<Job> {
  let src = cleanUrl(sourceUrl)
  if (!isFolder(src)) {
    const st = await source.stat(src)
    if (st?.container || (!st && (await source.stat(src + '/').catch(() => null)))) src += '/'
  }
  if (!target) return { source: src }
  let t = cleanUrl(target)
  if (isFolder(src) && !isFolder(t)) t += '/'
  // A file copied to a folder address goes into that folder under its own name.
  else if (!isFolder(src) && isFolder(t)) t += segmentOf(src)
  return { source: src, target: t }
}

export async function makePlan(req: PlanRequest): Promise<Plan> {
  const { action, source, signal } = req
  const target = req.target ?? source
  const plan: Plan = {
    action, jobs: req.jobs, conflict: req.conflict ?? 'keep-target', withAcl: !!req.withAcl && source.kind === 'pod' && target.kind === 'pod',
    source, target, items: [], removals: [], files: 0, folders: 0, bytes: 0, conflicts: [], scanFailures: [], problems: [], warnings: [],
  }
  let looked = 0
  const step = () => {
    if (signal?.aborted) throw new CancelledError()
    req.onProgress?.(++looked)
  }
  const roots = req.protectedRoots ?? []
  const protect = (url: string, isRoot: boolean) => {
    const hit = roots.find((r) => isInside(r, isFolder(url) ? url : url + '/'))
    if (parentOf(url) === null) return `${displayUrl(url)} is the root of a server`
    if (isRoot || (hit && sameUrl(hit, url))) return `${displayUrl(url)} is the root of a pod`
    return hit ? `${displayUrl(url)} contains the pod ${displayUrl(hit)}` : null
  }
  const problem = (p: string) => { if (!plan.problems.includes(p)) plan.problems.push(p) }
  const failed = (url: string, e: unknown) => plan.scanFailures.push({ url, step: 'list', message: (e as Error).message })
  const ignored = (urls: string[]) => urls.forEach((u) => plan.warnings.push(`The server lists ${u} as a member although it is not inside the folder. It is ignored.`))

  /** Everything below a folder, folders before their contents. Unreadable parts become scan failures. */
  const walk = async (folder: string, visit: (e: Entry & { aclUrl?: string; metaUrl?: string }) => void, guard?: (url: string, root: boolean) => void): Promise<void> => {
    step()
    let l
    try { l = await source_or(folder) } catch (e) { visit({ url: folder, container: true }); failed(folder, e); return }
    guard?.(folder, l.storageRoot)
    visit({ url: folder, container: true, aclUrl: l.aclUrl, metaUrl: l.metaUrl })
    ignored(l.foreign)
    for (const e of l.entries.filter((x) => !x.container)) visit(e)
    for (const e of l.entries.filter((x) => x.container)) await walk(e.url, visit, guard)
  }
  let walked: Space = source
  const source_or = async (folder: string) => {
    const l = await walked.list(folder)
    if (!l) throw new Error('not found (404)')
    return l
  }

  if (action !== 'copy' && source.kind === 'local') problem('Files on this Mac can only be copied. Delete them in the Finder.')
  if (action !== 'delete' && plan.conflict === 'replace' && target.kind === 'local') problem('"Replace" would delete files on this Mac. Choose another way to handle existing files.')
  if (!req.jobs.length) problem('Nothing is selected')

  const jobs = req.jobs.map((j) => ({ source: cleanUrl(j.source), target: j.target && cleanUrl(j.target) }))
  for (const j of jobs) {
    if (isAuxiliary(j.source)) problem(`${nameOf(j.source)} holds the permissions or metadata of another file. Change it through that file's permissions.`)
    if (j.target && isAuxiliary(j.target)) problem(`${nameOf(j.target)}: names ending in .acl or .meta are reserved.`)
    for (const k of jobs) {
      if (k === j) continue
      if (isFolder(k.source) && isInside(j.source, k.source)) problem(`${nameOf(j.source)} is selected twice: it is inside ${nameOf(k.source)}.`)
      if (j.target && k.target && sameUrl(j.target.replace(/\/$/, ''), k.target.replace(/\/$/, ''))) problem(`Two selected items would both become ${displayUrl(j.target)}.`)
    }
    if (action === 'delete') continue
    if (!j.target) { problem('Choose a target'); continue }
    if (isFolder(j.source) !== isFolder(j.target)) problem(`${nameOf(j.source)}: a folder can only go to a folder address and a file to a file address.`)
    if (sameUrl(j.source.replace(/\/$/, ''), j.target.replace(/\/$/, ''))) problem('Source and target are the same.')
    else if (isFolder(j.source) && isInside(j.target, j.source)) problem(`${displayUrl(j.source)} cannot go into itself.`)
    else if (plan.conflict === 'replace' && isFolder(j.target) && isInside(j.source, j.target)) problem('With "replace", the target folder would be cleared, and the source is inside it.')
  }
  if (plan.problems.length) return plan

  if (action === 'delete' || action === 'move') {
    for (const j of jobs) {
      const why = protect(j.source, false)
      if (why) problem(`${why}. It cannot be ${action === 'move' ? 'moved' : 'deleted'}.`)
    }
    if (plan.problems.length) return plan
  }
  const guard = action === 'copy' ? undefined : (url: string, root: boolean) => {
    const why = protect(url, root)
    if (why) problem(`${why}. It cannot be ${action === 'move' ? 'moved' : 'deleted'}.`)
  }

  if (action === 'delete') {
    for (const j of jobs) {
      if (isFolder(j.source)) await walk(j.source, (e) => plan.removals.push(e), guard)
      else {
        step()
        const st = await source.stat(j.source)
        if (!st) problem(`${displayUrl(j.source)} does not exist.`)
        else if (st.container) problem(`${displayUrl(j.source)} is a folder; its address must end in "/".`)
        else plan.removals.push({ url: j.source, container: false, size: st.size })
      }
    }
    count(plan, plan.removals)
    return plan
  }

  // ---------- copy and move ----------
  for (const j of jobs as { source: string; target: string }[]) {
    const map = (url: string) => j.target + url.slice(j.source.length)
    const found: (Entry & { aclUrl?: string; metaUrl?: string })[] = []
    if (isFolder(j.source)) {
      const l = await source.list(j.source)
      if (!l) { problem(`${displayUrl(j.source)} does not exist.`); continue }
      await walk(j.source, (e) => found.push(e), guard)
    } else {
      step()
      const st = await source.stat(j.source)
      if (!st) { problem(`${displayUrl(j.source)} does not exist.`); continue }
      if (st.container) { problem(`${displayUrl(j.source)} is a folder; its address must end in "/".`); continue }
      found.push({ url: j.source, container: false, size: st.size })
    }

    // What the target has already. Only folders that exist on both sides need a look.
    const there = new Map<string, Entry[]>()
    const unknown = new Map<string, string>()
    const look = async (folder: string) => {
      step()
      try {
        const l = await target.list(folder)
        if (l && plan.conflict === 'replace' && l.storageRoot) problem(`${displayUrl(folder)} is the root of a pod. "Replace" would clear it.`)
        if (l) { there.set(urlKey(folder), l.entries); ignored(l.foreign) }
      } catch (e) { unknown.set(urlKey(folder), (e as Error).message) }
    }
    const top: Entry[] = []
    if (isFolder(j.target)) {
      if (plan.conflict === 'replace') {
        const why = protect(j.target, false)
        if (why) { problem(`${why}. "Replace" would clear it.`); continue }
      }
      await look(j.target)
      const file = await target.stat(j.target.slice(0, -1)).catch(() => null)
      if (file && !file.container) top.push({ url: j.target.slice(0, -1), container: false })
      if (there.has(urlKey(j.target))) top.push({ url: j.target, container: true })
    } else {
      step()
      try {
        const st = await target.stat(j.target)
        if (st) top.push({ url: j.target, container: st.container })
        else if (await target.stat(j.target + '/').catch(() => null)) top.push({ url: j.target + '/', container: true })
      } catch (e) { unknown.set(urlKey(j.target), (e as Error).message) }
    }

    const blocked: string[] = []
    for (const e of found) {
      const t = map(e.url)
      const parent = parentOf(t)
      const siblings = e.url === j.source ? top : (parent && there.get(urlKey(parent))) || []
      const bare = urlKey(t).replace(/\/$/, '')
      const hit = siblings.find((s) => urlKey(s.url).replace(/\/$/, '') === bare)
      const item: PlanItem = { source: e.url, target: t, container: e.container, exists: !!hit, do: 'write', aclUrl: e.aclUrl, metaUrl: e.metaUrl, size: e.size }
      const block = (reason: string) => { item.do = 'blocked'; item.reason = reason; if (e.container) blocked.push(t) }
      const noLook = unknown.get(urlKey(t))
      if (blocked.some((b) => isInside(t, b))) block('its folder cannot be written')
      else if (noLook) block(`the target cannot be checked: ${noLook}`)
      else if (hit && hit.container !== e.container) {
        if (plan.conflict === 'keep-target') { item.do = 'skip'; item.reason = `the target has a ${hit.container ? 'folder' : 'file'} with this name`; if (e.container) blocked.push(t) }
        else block(`the target has a ${hit.container ? 'folder' : 'file'} with this name`)
      } else if (hit && !e.container) {
        plan.conflicts.push(item)
        if (plan.conflict === 'keep-target') { item.do = 'skip'; item.reason = 'exists in the target' }
        else {
          step()
          try { item.targetEtag = (await target.stat(t))?.etag } catch (err) { block(`the target cannot be checked: ${(err as Error).message}`) }
        }
      } else if (hit && e.container && e.url !== j.source) {
        await look(t)
        if (unknown.has(urlKey(t))) block(`the target cannot be checked: ${unknown.get(urlKey(t))}`)
      }
      plan.items.push(item)
    }

    if (plan.conflict === 'replace') {
      const wanted = new Set(found.map((e) => urlKey(map(e.url)).replace(/\/$/, '')))
      walked = target
      for (const list of there.values()) {
        for (const e of list) {
          if (wanted.has(urlKey(e.url).replace(/\/$/, ''))) continue
          if (e.container) await walk(e.url, (x) => plan.removals.push(x), (u, root) => { const why = protect(u, root); if (why) problem(`${why}. "Replace" would delete it.`) })
          else plan.removals.push(e)
        }
      }
      walked = source
    }
  }
  count(plan, plan.items.map((i) => ({ url: i.source, container: i.container, size: i.size })))
  if (plan.withAcl === false && req.withAcl && source.kind !== target.kind) plan.warnings.push('Permissions exist only in pods. They are not part of this copy.')
  if (action === 'move' && plan.scanFailures.length) plan.warnings.push('Some folders cannot be read, so nothing will be deleted at the source.')
  return plan
}

function count(plan: Plan, entries: Entry[]) {
  plan.files = entries.filter((e) => !e.container).length
  plan.folders = entries.filter((e) => e.container).length
  const sizes = entries.filter((e) => !e.container).map((e) => e.size)
  plan.bytes = sizes.every((s) => s != null) ? sizes.reduce<number>((a, s) => a + s!, 0) : null
}

export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** "12 files and 3 folders" */
export function countText(files: number, folders: number): string {
  const parts = [files || !folders ? plural(files, 'file') : '', folders ? plural(folders, 'folder') : '']
  return parts.filter(Boolean).join(' and ')
}
