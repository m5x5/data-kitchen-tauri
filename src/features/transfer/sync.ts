/**
 * One run of a synced pair of folders. What happens to each file is decided by zeroth-pod's
 * syncFolders(); here are the limits around it, and the rehearsal that shows a run in advance.
 */
import { syncFolders, type SyncAction, type SyncItem, type SyncReport, type SyncState, type SyncStateStore } from 'zeroth-pod/src/sync/engine.ts'
import { containedResources } from 'zeroth-pod/src/rdf.ts'
import { baseType } from 'zeroth-pod/src/layout.ts'
import { isCheckFile, type Checks } from './checks'
import { Access, whoText, widened, type Readers } from './access'
import type { Db } from './db'
import { checkWritable, inside, isRead, isStrong, LOOK, methodOf, missing, plural, readable, versionOf, type Fetch, type Login } from './login'
import { rehearse, withoutBodies, type Change, type Sizes } from './rehearse'

export type SideName = 'a' | 'b'
export interface Folder { url: string; login: Login }
export type Folders = Record<SideName, Folder>

/** What a person agreed to after a rehearsal. */
export interface SyncAgreement {
  /** Address → version that may be replaced or deleted. */
  touch: Map<string, string>
  /** Who can read the files that arrive on this side, but not the originals. */
  wider: Partial<Record<SideName, string>>
  /** The files that were on each side. If one is gone when the run begins, somebody has just deleted or moved it. */
  there: Record<SideName, string[]>
}

/** The run stopped before a change that somebody has to look at first. */
export class NeedsReview extends Error {}

export const other = (s: SideName): SideName => (s === 'a' ? 'b' : 'a')

/** The state of one pair in the database. */
export class DbState implements SyncStateStore {
  constructor(private db: Db, private id: string) {}
  load() { return this.db.get<SyncState>('state', this.id) }
  save(s: SyncState) { return this.db.put('state', this.id, s) }
  loadBase(path: string) { return this.db.get<string>('base', `${this.id} ${path}`) }
  saveBase(path: string, nquads: string) { return this.db.put('base', `${this.id} ${path}`, nquads) }
  removeBase(path: string) { return this.db.del('base', `${this.id} ${path}`) }
  async reset() {
    await this.db.del('state', this.id)
    await this.db.clear('base', `${this.id} `)
  }
}

/** For the rehearsal: reads the real state and forgets every change. */
const readOnly = (s: SyncStateStore): SyncStateStore => ({ load: () => s.load(), loadBase: (p) => s.loadBase(p), save: async () => {}, saveBase: async () => {}, removeBase: async () => {} })

/** The profile cards of the people logged in say where they log in. They are never synced. Nor are check files. */
const skipped = (f: Folders) => (path: string) => isCheckFile(path) || (['a', 'b'] as const).some((s) => f[s].url + path === f[s].login.webId.split('#')[0])

/** Both sides as listed at the beginning of a run, compared with the last one. */
interface Listing {
  /** Files of the last run that only the other side still has. */
  gone: Record<SideName, string[]>
  /** Folders of the last run that are gone as a whole, with the files in them. */
  folders: Record<SideName, string[]>
  left: Record<SideName, number>
  known: number
  /** Those of `paths` that are certainly not on this side. */
  without: (side: SideName, paths: string[]) => string[]
}

interface Limits {
  /** This change of something that exists is about to be made. Throws to stop. */
  touch: (side: SideName, change: { url: string; version: string; deletes: boolean }) => void
  /** Files that take their rules from above the synced folder arrive where more people can read them. */
  wider: (side: SideName, who: string) => void
  /** Asked once, when both sides are listed and before the first change. */
  before: (listing: Listing) => void
  listed: (n: number) => void
  /** Asked before the first change on a side. Throws when nothing may be changed there. */
  ready: (side: SideName) => Promise<void>
}

/** The fetches for both sides. Every request of a run passes here, in the rehearsal and in the real run. */
export function guarded(f: Folders, base: Record<SideName, Fetch>, known: string[], limits: Limits, signal: AbortSignal): Record<SideName, Fetch> & { seen: Record<SideName, Set<string>> } {
  const owners = new Set([f.a.login.webId, f.b.login.webId])
  const access = { a: new Access((u, i) => f.a.login.fetch(u, { ...i, signal }), owners), b: new Access((u, i) => f.b.login.fetch(u, { ...i, signal }), owners) }
  const seen = { a: new Set<string>(), b: new Set<string>() }
  const closed: string[] = []
  let count = 0
  let checked: Promise<void> | null = null
  const readied: Partial<Record<SideName, Promise<void>>> = {}
  /** Being written now. After a cancel that is finished, or the next run would not know what was written. */
  const finishing = { a: new Set<string>(), b: new Set<string>() }

  /** Compare both listings with the last run. What could not be listed is not counted as gone. */
  const check = async () => {
    const skip = skipped(f)
    const without = (s: SideName, paths: string[]) => paths.filter((p) => !skip(p) && !seen[s].has(p) && !closed.some((c) => p.startsWith(c)))
    const gone = (s: SideName) => without(s, known).filter((p) => seen[other(s)].has(p))
    const files = known.filter((p) => !p.endsWith('/') && !skip(p))
    const left = (s: SideName) => files.filter((p) => seen[s].has(p)).length
    const lists = (s: SideName) => {
      const all = gone(s)
      const lost = all.filter((p) => !p.endsWith('/'))
      return { files: lost, folders: all.filter((d) => d.endsWith('/') && lost.some((p) => p.startsWith(d))) }
    }
    const [a, b] = [lists('a'), lists('b')]
    limits.before({ gone: { a: a.files, b: b.files }, folders: { a: a.folders, b: b.folders }, left: { a: left('a'), b: left('b') }, known: files.length, without })
  }

  const make = (side: SideName): Fetch => async (input, init) => {
    const root = f[side].url
    const url = inside(root, input)
    const path = url.slice(root.length)
    const method = methodOf(input, init)
    if (isRead(method) && finishing[side].has(url)) return base[side](url, init)
    signal.throwIfAborted()
    if (isRead(method)) {
      const r = await base[side](url, { ...init, signal })
      if (method === 'GET' && url.endsWith('/') && !checked) {
        if (r.ok) {
          const members = containedResources(await r.clone().text(), url, baseType(r.headers.get('content-type') ?? 'text/turtle'))
          for (const m of members) if (m.startsWith(root)) seen[side].add(m.slice(root.length))
          limits.listed(count += members.length)
        } else if (missing(r)) seen[side].delete(path)
        else closed.push(path)
      }
      return r
    }
    if (method !== 'PUT' && method !== 'DELETE') throw new Error(`Refused ${method}`)
    // Creating the folder itself comes before the listing.
    if (path === '') {
      if (method !== 'PUT' || new Headers(init?.headers).get('if-none-match') !== '*') throw new Error(`Refused ${method} of the synced folder itself.`)
      return base[side](url, { ...init, signal })
    }
    await (checked ??= check())
    await (readied[side] ??= limits.ready(side))

    const headers = new Headers(init?.headers)
    const adds = headers.get('if-none-match') === '*'
    if (!adds) {
      if (!url.endsWith('/') && !isStrong(headers.get('if-match'))) throw new Error('the server gives this file no reliable version, so a change made at the same moment could be lost')
      const now = headers.get('if-match') ?? versionOf(await base[side](url, { method: 'HEAD', headers: LOOK, signal }))
      if (method === 'DELETE') {
        // Gone from the other side? A listing can leave out what it may not show, so ask for it.
        const there = await base[other(side)](f[other(side)].url + path, { method: 'HEAD', signal })
        if (!missing(there)) throw new Error('it is not certain that it was deleted on the other side')
      }
      // A folder changes when its files go; a server never deletes one that is not empty.
      if (!url.endsWith('/')) limits.touch(side, { url, version: now, deletes: method === 'DELETE' })
    }
    if (method === 'PUT' && !url.endsWith('/')) {
      const from = f[other(side)].url
      const [original, copy] = await Promise.all([access[other(side)].readers(from + path), access[side].readers(url)])
      const more = widened(original.readers, copy.readers)
      if (more) {
        // Rules are not synced. A file or folder with stricter rules of its own needs them on both sides first.
        if (original.from.length > from.length) throw new Error(`it has access rules of its own, but could be read by ${whoText(more)} on the other side. Set the rules there first.`)
        limits.wider(side, whoText(more))
      }
    }
    signal.throwIfAborted()
    finishing[side].add(url)
    const { signal: _, ...rest } = init ?? {}
    return base[side](url, rest)
  }
  return { a: make('a'), b: make('b'), seen }
}

export interface SyncOptions {
  signal: AbortSignal
  onProgress?: (p: { step: 'looking' | 'syncing'; done: number; total: number }) => void
}

const run = async (f: Folders, fetches: Record<SideName, Fetch>, state: SyncStateStore, { onProgress }: SyncOptions, signal: AbortSignal): Promise<SyncReport> => {
  const report = await syncFolders({
    a: { root: f.a.url, fetch: fetches.a },
    b: { root: f.b.url, fetch: fetches.b },
    state, signal,
    exclude: skipped(f),
    onProgress: (e) => onProgress?.({ step: 'syncing', done: e.done, total: e.total }),
  })
  signal.throwIfAborted()
  return report
}

export interface SyncPreview {
  /** What happens to every file that is not the same already. */
  items: SyncItem[]
  /** Paths by what happens on each side. */
  changes: Record<SideName, Record<Change['kind'], string[]>>
  exists: Record<SideName, boolean>
  readers: Record<SideName, Readers>
  same: number
  sizes: Sizes
  agreement: SyncAgreement
}

export async function previewSync(f: Folders, state: SyncStateStore, options: SyncOptions): Promise<SyncPreview> {
  const { signal, onProgress } = options
  await Promise.all([checkWritable(f.a.login, f.a.url, signal), checkWritable(f.b.login, f.b.url, signal)])
  const agreement: SyncAgreement = { touch: new Map(), wider: {}, there: { a: [], b: [] } }
  const sizes: Sizes = { bytes: 0, unknown: false }
  const reads = (s: SideName): Fetch => (u, i) => f[s].login.fetch(u, { ...i, signal })
  const has = (s: SideName) => async (url: string) => (await reads(s)(url, { method: 'HEAD' })).ok
  const exists = { a: await has('a')(f.a.url), b: await has('b')(f.b.url) }
  const stage = (s: SideName) => rehearse(withoutBodies(reads(s), (u) => has(other(s))(f[other(s)].url + u.slice(f[s].url.length)), sizes), { readsBack: false })
  const stages = { a: stage('a'), b: stage('b') }
  const known = Object.keys((await state.load())?.entries ?? {})
  const fetches = guarded(f, { a: stages.a.fetch, b: stages.b.fetch }, known, {
    touch: (_, c) => agreement.touch.set(c.url, c.version),
    wider: (s, who) => { agreement.wider[s] = who },
    before: () => {},
    listed: (n) => onProgress?.({ step: 'looking', done: n, total: 0 }),
    ready: async () => {},
  }, signal)
  const report = await run(f, fetches, readOnly(state), { ...options, onProgress: (p) => onProgress?.({ ...p, step: 'looking' }) }, signal)
  for (const s of ['a', 'b'] as const) agreement.there[s] = [...fetches.seen[s]].filter((p) => !p.endsWith('/'))
  const kinds = (s: SideName) => {
    const out: Record<Change['kind'], string[]> = { add: [], replace: [], delete: [] }
    for (const c of stages[s].changes) if (c.url !== f[s].url && (c.kind === 'delete' || !c.url.endsWith('/'))) out[c.kind].push(c.url.slice(f[s].url.length))
    return out
  }
  const owners = new Set([f.a.login.webId, f.b.login.webId])
  const readers = async (s: SideName) => (await new Access(reads(s), owners).readers(`${f[s].url}new`)).readers
  return {
    items: report.items.filter((i) => !['unchanged', 'identical'].includes(i.action)),
    same: report.items.filter((i) => ['unchanged', 'identical'].includes(i.action) && !i.path.endsWith('/')).length,
    changes: { a: kinds('a'), b: kinds('b') },
    exists, sizes, agreement,
    readers: { a: await readers('a'), b: await readers('b') },
  }
}

/** Many files gone at once are more likely a pod that is broken or was reset than a person tidying up. */
export function shrunk(gone: number, left: number, known: number): boolean {
  return gone > 0 && (left === 0 || (gone >= 5 && gone * 3 >= known))
}

/**
 * A real run. With `agreed` it is the run that a person has just looked at, and it stops at every change of existing files that was
 * not shown. Without, it is an ordinary later run: it stops when a side has lost many files. Both stop when
 * more people can read a side than `wider` says.
 */
export async function runSync(f: Folders, state: SyncStateStore, wider: SyncAgreement['wider'], agreed: SyncAgreement | null, options: SyncOptions & { checks: Checks }): Promise<SyncReport> {
  const halt = new AbortController()
  options.signal.throwIfAborted()
  options.signal.addEventListener('abort', () => halt.abort(options.signal.reason), { once: true })
  const stop = (why: string): never => {
    const e = new NeedsReview(why)
    halt.abort(e)
    throw e
  }
  const known = Object.keys((await state.load())?.entries ?? {})
  const { checks } = options
  const base = { a: f.a.login.fetch, b: f.b.login.fetch }
  const fetches = guarded(f, base, known, {
    touch: (_, c) => {
      if (agreed && (!c.version || agreed.touch.get(c.url) !== c.version)) stop(`Something was changed after you checked: ${c.url}`)
    },
    wider: (s, who) => { if (wider[s] !== who) stop(`${f[s].url} can now be read by ${who}.`) },
    before: ({ gone, folders, left, known: all, without }) => {
      for (const s of ['a', 'b'] as const) {
        const lost = agreed ? without(s, agreed.there[s]) : []
        if (lost.length) stop(`${plural(lost.length, 'file')} disappeared from ${f[s].url} after you checked: ${readable(lost[0])}${lost.length > 1 ? ' and others' : ''}`)
        if (agreed) continue
        const [folder] = folders[s].sort((x, y) => x.length - y.length)
        if (folder) stop(`The folder ${readable(folder)} disappeared from ${f[s].url} since the last sync.`)
        if (shrunk(gone[s].length, left[s], all)) stop(`${plural(gone[s].length, 'file')} of ${all} disappeared from ${f[s].url} since the last sync.`)
      }
    },
    listed: (n) => options.onProgress?.({ step: 'looking', done: n, total: 0 }),
    ready: async (s) => {
      // Without this answer nothing at all is changed, so it ends the run and not only one file.
      try { await checks.conditions(f[s], halt.signal) } catch (e) { halt.abort(e); throw e }
    },
  }, halt.signal)
  try {
    // Every pair passes here once before it runs by itself. A folder that was synced before and has
    // vanished must not come back empty: the library refuses it, so it is left alone here.
    if (agreed && !(known.length && (await Promise.all([f.a, f.b].map((x) => x.login.fetch(x.url, { method: 'HEAD', signal: halt.signal })))).some(missing))) await checks.separate(f.a, f.b, halt.signal)
    return await run(f, fetches, state, options, halt.signal)
  } catch (e) {
    throw halt.signal.aborted ? halt.signal.reason : e
  }
}

/** What the library did with a file, for people. `names`: what the two sides are called. */
export function actionText(i: SyncItem, names: Record<SideName, string>): string {
  const texts: Record<SyncAction, string> = {
    unchanged: 'unchanged',
    identical: 'the same on both sides',
    'copied-a-to-b': `copied to ${names.b}`,
    'copied-b-to-a': `copied to ${names.a}`,
    merged: 'changed on both sides, merged',
    'conflict-copy': 'changed on both sides, both versions kept',
    'deleted-on-a': `deleted in ${names.a}`,
    'deleted-on-b': `deleted in ${names.b}`,
    restored: 'deleted on one side but changed on the other, kept',
    'created-container': 'folder created',
    failed: i.detail ?? 'not synced',
  }
  return texts[i.action]
}
