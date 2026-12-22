/**
 * Copy a file or folder to another pod and, as a step of its own, remove the originals. The work is
 * done by zeroth-pod's migrate(); here are the limits around it and what the person agreed to.
 */
import { migrate, type MigrationReport } from 'zeroth-pod/src/migrate.ts'
import { parseLinks } from 'zeroth-pod/src/crawl.ts'
import { Access, whoText, widened, type Readers } from './access'
import { canonical, checkWritable, inside, isRead, isRules, isStrong, LOOK, methodOf, missing, overlap, parentOf, versionOf, what, type Fetch, type Login } from './login'
import { isCheckFile, UnsafeServer, type Checks } from './checks'
import type { Pairs } from './pairs'
import { rehearse, withoutBodies, type Sizes } from './rehearse'

export interface CopyJob {
  /** A folder (ends in "/") or a file. */
  source: string
  from: Login
  /** The folder that the source goes into. */
  into: string
  to: Login
  conflicts: 'skip' | 'overwrite'
}

export interface Problem { path: string; reason: string }

/** Everything the real run may do beyond adding new files that no more people can read. */
export interface Agreement {
  /** Address → version that may be replaced. */
  replace: Map<string, string>
  /** Address → who can read it in addition. */
  wider: Map<string, string>
}

export interface CopyPreview {
  job: CopyJob
  /** Where the copy will be. */
  address: string
  exists: boolean
  /** The run briefly puts an empty check file into the target. */
  checkFile: boolean
  /** Paths below the source. Files only; rules are counted separately. */
  add: string[]
  replace: string[]
  same: string[]
  /** The target has another file of this name. It stays. */
  kept: string[]
  problems: Problem[]
  sizes: Sizes
  rules: { copied: number; replaced: number; kept: string[] }
  /** Who can read what comes without rules of its own. */
  readers: Readers
  /** The source has access rules of a kind that cannot be copied. */
  otherRules: boolean
  wider: { path: string; who: string }[]
  agreement: Agreement
}

export interface CopyResult {
  copied: number
  same: number
  kept: string[]
  rulesKept: string[]
  problems: Problem[]
  verified: number
  /** Nothing failed: every file is in the target, or another version of it was kept there. */
  complete: boolean
  /** The source tells versions apart reliably. Without that, originals are not offered for removal. */
  strongVersions: boolean
  /** The copy is certainly not the original under another address. Without that, too. */
  apart: boolean
}

/** The pods are not as they were when the person agreed. */
export class Stopped extends Error {}

export interface Progress { step: 'looking' | 'copying' | 'removing'; done: number; total: number; path?: string }
export interface LookOptions { signal: AbortSignal; onProgress?: (p: Progress) => void }
export interface RunOptions extends LookOptions { checks: Checks }
export interface RemoveOptions extends LookOptions { pairs: Pairs }

const NO_VERSION = 'its server gives it no reliable version, so an edit made at the last moment could be lost'

/** What migrate() copies from and to. A single file is copied out of a folder that lists only that file. */
function roots(job: Pick<CopyJob, 'source' | 'into'>) {
  const single = !job.source.endsWith('/')
  const src = single ? parentOf(job.source) : job.source
  const name = job.source.split('/').slice(3).filter(Boolean).pop()
  // A whole server has no name to give to a new folder.
  const dst = single || !name ? job.into : `${job.into}${name}/`
  return { single, src, dst, address: single ? dst + job.source.slice(src.length) : dst }
}
export const copyAddress = (source: string, into: string) => roots({ source, into }).address

export function copyProblem(source: string, into: string): string | null {
  const address = copyAddress(source, into)
  if (canonical(source) === canonical(address)) return 'It is already there.'
  return source.endsWith('/') ? overlap(source, address) : null
}

/** Before anything is written or deleted. A target that does not exist yet cannot be the source. False: not certain. */
async function areApart(job: CopyJob, checks: Checks, signal: AbortSignal): Promise<boolean> {
  const { src, dst } = roots(job)
  if (missing(await job.to.fetch(dst, { method: 'HEAD', signal }))) return true
  return checks.apart({ url: dst, login: job.to }, { url: src, login: job.from }, signal)
}

interface Seen { otherRules: boolean; weak: boolean }
const fresh = (): Seen => ({ otherRules: false, weak: false })

function sourceFetch(job: CopyJob, signal: AbortSignal, seen: Seen): Fetch {
  const { single, src } = roots(job)
  return async (input, init) => {
    const url = inside(src, input)
    if (!isRead(methodOf(input, init))) throw new Error('The source is only read.')
    if (single && url === src) return new Response(`<${src}> <http://www.w3.org/ns/ldp#contains> <${job.source}> .`, { headers: { 'content-type': 'text/turtle' } })
    if (single && url !== job.source && url !== `${job.source}.acl`) throw new Error('Not part of this copy.')
    const r = await job.from.fetch(url, { ...init, signal })
    if (r.ok && !isRules(url)) {
      const rules = parseLinks(r.headers.get('link')).find((l) => l.rel.includes('acl'))
      if (rules && !isRules(rules.href)) seen.otherRules = true
      if (!url.endsWith('/') && !isStrong(versionOf(r))) seen.weak = true
    }
    return r
  }
}

interface Watch {
  wider: (url: string, who: string) => void
  replace: (url: string, version: string) => void
}

/** Every write into the target passes here, in the rehearsal and in the real run. */
function targetFetch(job: CopyJob, base: Fetch, watch: Watch, signal: AbortSignal): Fetch {
  const { src, dst } = roots(job)
  const owners = new Set([job.from.webId, job.to.webId])
  const before = new Access((u, i) => job.from.fetch(u, { ...i, signal }), owners)
  const after = new Access((u, i) => base(u, { ...i, signal }), owners)
  const moved = (id: string) => (id.startsWith(src) ? dst + id.slice(src.length) : id)
  const created = new Set<string>()
  return async (input, init) => {
    const url = inside(dst, input)
    const method = methodOf(input, init)
    if (isRead(method)) return base(url, { ...init, signal })
    if (method !== 'PUT') throw new Error(`Refused ${method} in the target.`)
    const head = await base(url, { method: 'HEAD', headers: LOOK, signal })
    if (!head.ok && !missing(head)) return head
    if (head.ok) {
      // Not every server honours the condition.
      if (new Headers(init?.headers).get('if-none-match') === '*') return new Response(null, { status: 412 })
      if (!url.endsWith('/') && !isStrong(new Headers(init?.headers).get('if-match'))) throw new Error(NO_VERSION)
      watch.replace(url, versionOf(head))
    }
    if (isRules(url)) {
      const subject = url.slice(0, -4)
      // New rules for something that was there before can open it.
      if (!created.has(subject) && !missing(await base(subject, { method: 'HEAD', signal }))) {
        const more = widened((await after.readers(subject)).readers, after.in(await new Response(init?.body).text(), url))
        if (more) watch.wider(url, whoText(more))
      }
    } else if (!url.endsWith('/')) {
      const [a, b] = await Promise.all([before.readers(src + url.slice(dst.length)), after.readers(url)])
      const more = widened(a.readers, b.readers, moved)
      if (more) watch.wider(url, whoText(more))
    }
    const r = await base(url, { ...init, signal })
    if (r.ok && !head.ok) created.add(url)
    if (isRules(url)) after.changed(url)
    return r
  }
}

const settings = (job: CopyJob) => ({
  webIds: job.from.webId === job.to.webId ? undefined : { [job.from.webId]: job.to.webId },
  targetOwner: job.to.webId,
  conflicts: job.conflicts,
  exclude: isCheckFile,
})

const problemsOf = (report: MigrationReport): Problem[] => report.items.filter((i) => i.status === 'failed').map((i) => ({ path: i.path, reason: i.error ?? 'failed' }))
const pathsOf = (report: MigrationReport, rules: boolean, ...how: string[]) => report.items.filter((i) => isRules(i.path) === rules && how.includes(i.status)).map((i) => i.path)

export async function previewCopy(job: CopyJob, { signal, onProgress }: LookOptions): Promise<CopyPreview> {
  const problem = copyProblem(job.source, job.into)
  if (problem) throw new Error(problem)
  const { src, dst, address } = roots(job)
  await checkWritable(job.to, job.into, signal)
  const seen = fresh()
  const sizes: Sizes = { bytes: 0, unknown: false }
  const agreement: Agreement = { replace: new Map(), wider: new Map() }
  const read: Fetch = (u, i) => job.to.fetch(u, { ...i, signal })
  const has = async (url: string) => (await read(url, { method: 'HEAD' })).ok
  const exists = await has(address)
  const report = await migrate({
    from: { root: src, fetch: withoutBodies(sourceFetch(job, signal, seen), (u) => has(dst + u.slice(src.length)), sizes) },
    to: {
      root: dst,
      fetch: targetFetch(job, rehearse(read, { readsBack: true }).fetch, { wider: (u, who) => agreement.wider.set(u, who), replace: (u, v) => agreement.replace.set(u, v) }, signal),
    },
    ...settings(job),
    signal,
    onProgress: (e) => onProgress?.({ step: 'looking', done: e.done, total: e.total, path: e.path }),
  })
  signal.throwIfAborted()
  const path = (url: string) => url.slice(dst.length)
  const replaced = new Set([...agreement.replace.keys()].map(path))
  const written = pathsOf(report, false, 'copied', 'rewritten')
  const rules = pathsOf(report, true, 'copied', 'rewritten')
  const access = new Access(read, new Set([job.from.webId, job.to.webId]))
  return {
    job, address, exists, checkFile: await has(dst), sizes, agreement,
    add: written.filter((p) => !replaced.has(p)),
    replace: written.filter((p) => replaced.has(p)),
    same: pathsOf(report, false, 'unchanged'),
    kept: pathsOf(report, false, 'skipped-exists'),
    problems: problemsOf(report),
    rules: { copied: rules.filter((p) => !replaced.has(p)).length, replaced: rules.filter((p) => replaced.has(p)).length, kept: pathsOf(report, true, 'skipped-exists') },
    readers: (await access.readers(exists && address.endsWith('/') ? `${address}new` : `${job.into}new`)).readers,
    otherRules: seen.otherRules,
    wider: [...agreement.wider].map(([u, who]) => ({ path: path(u), who })),
  }
}

export async function runCopy({ job, agreement }: Pick<CopyPreview, 'job' | 'agreement'>, { checks, signal, onProgress }: RunOptions): Promise<CopyResult> {
  const { src, dst } = roots(job)
  const halt = new AbortController()
  signal.throwIfAborted()
  signal.addEventListener('abort', () => halt.abort(signal.reason), { once: true })
  const seen = fresh()
  const stop = (why: string): never => {
    const e = new Stopped(why)
    halt.abort(e)
    throw e
  }
  const name = (url: string) => what(url.slice(dst.length)).replace(/^the /, 'The ')
  try {
    const apart = await areApart(job, checks, halt.signal)
    if (agreement.replace.size && checks.safe(dst) === undefined) throw new Error('It cannot be checked whether this server protects files that were just changed, because nothing new can be written there. So nothing is replaced. Choose Skip to copy the rest.')
    if (agreement.replace.size && !checks.safe(dst)) throw new UnsafeServer(dst)
    const report = await migrate({
      from: { root: src, fetch: sourceFetch(job, halt.signal, seen) },
      to: {
        root: dst,
        fetch: targetFetch(job, job.to.fetch, {
          wider: (u, who) => { if (agreement.wider.get(u) !== who) stop(`${name(u)} could now be read by ${who}.`) },
          replace: (u, v) => { if (!v || agreement.replace.get(u) !== v) stop(`${name(u)} was changed in the target after you checked.`) },
        }, halt.signal),
      },
      ...settings(job),
      signal: halt.signal,
      onProgress: (e) => onProgress?.({ step: e.phase === 'plan' ? 'looking' : 'copying', done: e.done, total: e.total, path: e.path }),
    })
    halt.signal.throwIfAborted()
    return {
      copied: pathsOf(report, false, 'copied', 'rewritten').length,
      same: pathsOf(report, false, 'unchanged').length,
      kept: pathsOf(report, false, 'skipped-exists'),
      rulesKept: pathsOf(report, true, 'skipped-exists'),
      problems: problemsOf(report),
      verified: report.items.filter((i) => i.verified && !isRules(i.path)).length,
      complete: report.failed === 0,
      strongVersions: !seen.weak,
      apart,
    }
  } catch (e) {
    throw halt.signal.aborted ? halt.signal.reason : e
  }
}

export interface RemoveResult {
  removed: string[]
  /** Originals that are still there, with the reason. */
  stayed: Problem[]
}

/**
 * Remove the originals. Everything is compared with the target once more. The target is only read, so
 * whatever is missing there makes the library stop before anything is deleted. Nothing is removed from a
 * folder that is kept in sync: the next sync would delete the files on its other side, maybe the copies.
 */
export function removeOriginals(job: CopyJob, { pairs, signal, onProgress }: RemoveOptions): Promise<RemoveResult> {
  return pairs.whileNotSynced({ url: job.source, login: job.from }, signal, (still) => remove(job, pairs.checks, still, { signal, onProgress }))
}

/** `still` is asked before each deletion and throws when the originals belong to a sync now. */
async function remove(job: CopyJob, checks: Checks, still: () => Promise<void>, { signal, onProgress }: LookOptions): Promise<RemoveResult> {
  const { src, dst } = roots(job)
  const read = sourceFetch(job, signal, fresh())
  const removed: string[] = []
  const refused = new Map<string, string>()
  let files = 0
  let tried = 0
  /** Path → version of the copy that the original was compared with. */
  const copies = new Map<string, string>()
  if (!(await areApart(job, checks, signal))) throw new Error('It is not certain that the copy is in another place than the original: the check file could not be created there, or not looked for. Nothing was removed.')
  await checks.conditions({ url: src, login: job.from }, signal)
  const report = await migrate({
    from: {
      root: src,
      fetch: async (input, init) => {
        if (methodOf(input, init) !== 'DELETE') return read(input, init)
        const url = inside(src, input)
        const path = url.slice(src.length)
        if (!isRules(url) && !url.endsWith('/')) {
          if (!isStrong(new Headers(init?.headers).get('if-match'))) {
            refused.set(path, NO_VERSION)
            return new Response(null, { status: 412 })
          }
          // The copy may have been changed or deleted since the comparison.
          const copy = await job.to.fetch(dst + path, { method: 'HEAD', headers: LOOK, signal })
          if (!copy.ok || !versionOf(copy) || versionOf(copy) !== copies.get(path)) {
            refused.set(path, 'its copy was changed in the meantime')
            return new Response(null, { status: 412 })
          }
        }
        await still()
        const r = await job.from.fetch(url, { ...init, signal })
        if (r.ok && !isRules(url) && !url.endsWith('/')) removed.push(path)
        else if (!r.ok) refused.set(path, r.status === 412 ? 'it was changed in the meantime' : r.status === 409 && url.endsWith('/') ? 'something new is in it' : `the pod answered ${r.status}`)
        return r
      },
    },
    to: {
      root: dst,
      fetch: async (input, init) => {
        const url = inside(dst, input)
        if (!isRead(methodOf(input, init))) throw new Error('it is not in the target, or not with these access rules')
        const r = await job.to.fetch(url, { ...init, signal })
        const path = url.slice(dst.length)
        // The first version seen counts, so a later change is noticed whenever it happens. A server can
        // give each representation a version of its own, so only the same Accept header compares.
        if (r.ok && !copies.has(path) && new Headers(init?.headers).get('accept') === LOOK.accept) copies.set(path, versionOf(r))
        return r
      },
    },
    ...settings(job),
    conflicts: 'skip',
    deleteSource: true,
    signal,
    onProgress: (e) => {
      // The library goes on counting past its total here, so the originals are counted on their own.
      const file = !!e.path && !isRules(e.path) && !e.path.endsWith('/')
      if (file && e.phase === 'copy') files++
      if (file && e.phase === 'delete') tried++
      onProgress?.(e.phase === 'delete' ? { step: 'removing', done: tried, total: files, path: e.path } : { step: 'looking', done: e.done, total: e.total, path: e.path })
    },
  })
  const status = new Map(report.items.map((i) => [i.path, i.status]))
  const reason = (path: string) => refused.get(path)
    ?? (path.endsWith('/') ? (report.keptInSource.some((p) => p !== path && p.startsWith(path)) ? 'something in it stayed' : 'something new is in it') : status.get(path) === 'skipped-exists' ? 'the target has another version' : 'its access rules are different in the target, or it changed')
  return { removed, stayed: [...problemsOf(report), ...report.keptInSource.map((path) => ({ path, reason: reason(path) }))] }
}
