/** The list of synced folders: when each one runs, what happened, and what waits for a person. */
import type { SyncItem } from 'zeroth-pod/src/sync/engine.ts'
import { Checks, UnsafeServer, type Lock } from './checks'
import type { Db } from './db'
import { canonical, LoggedOut, overlap, parentOf, type Login } from './login'
import { DbState, NeedsReview, previewSync, runSync, type Folders, type SideName, type SyncAgreement, type SyncOptions, type SyncPreview } from './sync'

export interface PairSide {
  url: string
  webId: string
  /** In the embedded pod: the path in it. Its address can change when its port is taken. */
  local?: string
}

export interface LastRun {
  at: number
  changed: number
  failed: number
  /** What happened, without files that were left alone. At most `KEEP` of them. */
  items: SyncItem[]
  total: number
}

export interface Pair {
  id: string
  a: PairSide
  b: PairSide
  /** Minutes between runs; 0: only by hand. */
  minutes: number
  paused: boolean
  /** Why somebody has to look before it goes on. */
  review: string | null
  wider: SyncAgreement['wider']
  last: LastRun | null
  /** Why the latest run did not finish. */
  error: string | null
  /** Runs in a row that did not finish or could not sync everything. */
  failures: number
  nextAt: number
}

export type Running = { step: 'looking' | 'syncing'; done: number; total: number }
/** A login for this side, or the reason why there is none now. */
export type LoginFor = (side: PairSide) => Login | { wait: string } | { moved: true }

export interface Deps {
  db: Db
  loginFor: LoginFor
  /** Runs `work` while nobody else, in this window or another, has the lock. False: somebody has it. With `wait` it waits. */
  lock: Lock
  now: () => number
}

const KEEP = 200
const MINUTE = 60_000
const MOVED = 'The address of the local pod has changed.'
/** Held while originals are removed, and while a pair is stored: neither may begin during the other. */
const CHANGES = 'dk-pairs'
const BUSY = 'Originals of a copy are being removed right now, or a sync is just being set up. Try again when that is finished.'
const isLogin = (l: ReturnType<LoginFor>): l is Login => 'fetch' in l

/** Longer pauses after each failure, at most an hour (or the normal interval, if that is longer). */
export const pauseAfter = (minutes: number, failures: number) => MINUTE * Math.max(minutes, Math.min(60, minutes * 2 ** Math.min(failures, 10)))

export class Pairs {
  list: Pair[] = []
  loaded = false
  readonly running = new Map<string, Running>()
  private aborts = new Map<string, AbortController>()
  private subs = new Set<() => void>()
  private busy = false

  readonly checks: Checks

  constructor(private deps: Deps) { this.checks = new Checks(deps.db, deps.lock) }

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f) } }
  private emit() { this.subs.forEach((f) => f()) }

  async load() {
    this.list = (await this.deps.db.all<Pair>('pairs')).sort((x, y) => x.id.localeCompare(y.id))
    this.loaded = true
    this.emit()
  }

  private async change(id: string, patch: Partial<Pair>): Promise<Pair | undefined> {
    const pair = await this.deps.db.get<Pair>('pairs', id)
    if (!pair) return undefined
    const next = { ...pair, ...patch }
    await this.deps.db.put('pairs', id, next)
    this.list = this.list.map((p) => (p.id === id ? next : p))
    this.emit()
    return next
  }

  private folders(p: Pick<Pair, 'a' | 'b'>): Folders | { wait: string } | { moved: true } {
    const a = this.deps.loginFor(p.a)
    const b = this.deps.loginFor(p.b)
    if (!isLogin(a)) return a
    if (!isLogin(b)) return b
    return { a: { url: p.a.url, login: a }, b: { url: p.b.url, login: b } }
  }
  /** Why this pair cannot run now, or null. */
  waiting(p: Pair): string | null {
    const f = this.folders(p)
    return 'wait' in f ? f.wait : 'moved' in f ? MOVED : null
  }
  private ready(p: Pick<Pair, 'a' | 'b'>): Folders {
    const f = this.folders(p)
    if ('wait' in f) throw new Error(f.wait)
    if ('moved' in f) throw new Error(MOVED)
    return f
  }

  /**
   * Why two folders cannot become a pair. Pairs may share a folder. A ring may not come about: there every
   * change arrives twice, and with folders inside each other copies of copies would never end.
   */
  private problem(p: Pick<Pair, 'a' | 'b'>): string | null {
    const direct = overlap(p.a.url, p.b.url)
    if (direct) return direct
    const reached = [p.a.url]
    for (const from of reached) {
      for (const x of this.list) {
        for (const [near, far] of [[x.a.url, x.b.url], [x.b.url, x.a.url]]) if (overlap(near, from) && !reached.includes(far)) reached.push(far)
      }
    }
    if (!reached.some((u) => overlap(u, p.b.url))) return null
    const same = this.list.some((x) => [x.a.url, x.b.url].map(canonical).sort().join() === [p.a.url, p.b.url].map(canonical).sort().join())
    return same ? 'These folders are already kept in sync.' : 'These folders are already connected through other synced folders. A change would go round in a circle.'
  }

  /** The sync that `url` belongs to: it is one of its folders, or in one, or around one. */
  syncOf(url: string): Pair | null {
    return this.list.find((p) => overlap(p.a.url, url) || overlap(p.b.url, url)) ?? null
  }

  /**
   * Runs `work`, which deletes `source` or files in it, only when no sync has anything to do with it, under
   * whatever address. No sync can be added meanwhile. `work` asks again before every deletion.
   */
  async whileNotSynced<T>(source: { url: string; login: Login }, signal: AbortSignal, work: (still: () => Promise<void>) => Promise<T>): Promise<T> {
    const refuse = (p: Pair, more = ''): never => { throw new Error(`The originals cannot be removed, because ${p.a.url} is kept in sync with ${p.b.url}${p.paused ? ' (paused now)' : ''}${more}. The sync would delete them on the other side, too. Stop that sync first, then check again and remove the originals.`) }
    const near = () => { const p = this.syncOf(source.url); if (p) refuse(p) }
    const places = () => this.list.map((p) => `${p.id} ${p.a.url} ${p.b.url}`)
    let result: { value: T } | null = null
    const free = await this.deps.lock(CHANGES, false, async () => {
      await this.load()
      near()
      const known = new Set(places())
      const single = !source.url.endsWith('/')
      const at = { url: single ? parentOf(source.url) : source.url, login: source.login }
      for (const p of [...this.list]) {
        let hit
        try {
          const f = this.ready(p)
          hit = await this.checks.meets(at, single, [f.a, f.b], signal)
        } catch (e) {
          if (signal.aborted) throw e
          throw new Error(`It is not certain that the originals are outside the sync of ${p.a.url} with ${p.b.url}: ${(e as Error).message} Nothing was removed. When both folders can be reached it can be checked again. Or stop that sync first.`)
        }
        if (hit) refuse(p, `, and ${hit.url} and ${source.url} are the same place or one is inside the other`)
      }
      const still = async () => {
        await this.load()
        near()
        if (places().some((x) => !known.has(x))) throw new Error('A sync was added or changed while the originals were being removed, so this was stopped.')
      }
      result = { value: await work(still) }
    })
    if (!free) throw new Error(BUSY)
    return result!.value
  }

  /** What a first run, or the next run of `id`, would do. */
  async preview(p: Pick<Pair, 'a' | 'b'> & { id?: string }, options: SyncOptions): Promise<SyncPreview> {
    if (!p.id) await this.load()
    const problem = p.id ? overlap(p.a.url, p.b.url) : this.problem(p)
    if (problem) throw new Error(problem)
    for (const s of [p.a, p.b]) if (this.checks.safe(s.url) === false) throw new UnsafeServer(s.url)
    return previewSync(this.ready(p), new DbState(this.deps.db, p.id ?? 'preview'), options)
  }

  /** Keep a pair after its rehearsal was agreed to, and run it. */
  async add(sides: Pick<Pair, 'a' | 'b' | 'minutes'>, agreed: SyncAgreement): Promise<string> {
    const pair: Pair = { ...sides, id: `${this.deps.now().toString(36)}-${crypto.randomUUID()}`, paused: false, review: 'The first sync did not finish.', wider: agreed.wider, last: null, error: null, failures: 0, nextAt: 0 }
    const free = await this.deps.lock(CHANGES, false, async () => {
      // Another window may have added one meanwhile.
      await this.load()
      const problem = this.problem(sides)
      if (problem) throw new Error(problem)
      await this.deps.db.put('pairs', pair.id, pair)
      this.list = [...this.list, pair]
    })
    if (!free) throw new Error(BUSY)
    // run() tells the views at once, and then the pair already counts as running, not as waiting for a person.
    void this.run(pair.id, agreed)
    return pair.id
  }

  /** Go on after a review. */
  async approve(id: string, agreed: SyncAgreement) {
    await this.change(id, { wider: agreed.wider, paused: false })
    await this.run(id, agreed)
  }

  /**
   * One run. Without `agreed` nothing happens while the pair waits for a review. `false`: it did not run,
   * because another run of it is going on, here or in another window.
   */
  async run(id: string, agreed: SyncAgreement | null = null): Promise<boolean> {
    if (this.running.has(id)) return false
    const abort = new AbortController()
    this.running.set(id, { step: 'looking', done: 0, total: 0 })
    this.aborts.set(id, abort)
    this.emit()
    try {
      return await this.deps.lock(`dk-sync-${id}`, false, () => this.work(id, agreed, abort.signal))
    } finally {
      this.running.delete(id)
      this.aborts.delete(id)
      this.emit()
    }
  }

  private async work(id: string, agreed: SyncAgreement | null, signal: AbortSignal) {
    // Another window may have changed or removed it.
    const pair = await this.deps.db.get<Pair>('pairs', id)
    if (!pair || (pair.review && !agreed)) return
    const now = this.deps.now
    const failed = (patch: Partial<Pair>) => this.change(id, { failures: pair.failures + 1, nextAt: now() + pauseAfter(pair.minutes, pair.failures + 1), ...patch })
    try {
      const f = this.folders(pair)
      if ('moved' in f) return void await this.change(id, { review: MOVED })
      if ('wait' in f) return
      const state = new DbState(this.deps.db, id)
      // Without it a deletion looks like a new file, and an old version like an edit.
      if (!agreed && !(await state.load())) return void await this.change(id, { review: 'The record of the last sync is missing, so both folders have to be compared from the start.' })
      let shown = 0
      const report = await runSync(f, state, pair.wider, agreed, {
        signal, checks: this.checks,
        onProgress: (p) => {
          this.running.set(id, p)
          if (Date.now() - shown > 100) { shown = Date.now(); this.emit() }
        },
      })
      const items = report.items.filter((i) => !['unchanged', 'identical'].includes(i.action))
      items.sort((x, y) => Number(y.action === 'failed') - Number(x.action === 'failed'))
      const last: LastRun = { at: now(), changed: report.changed - report.failed, failed: report.failed, items: items.slice(0, KEEP), total: items.length }
      // A run that found nothing to do does not hide what the one before it did.
      const quiet = !items.length && pair.last && !pair.last.failed
      const patch: Partial<Pair> = { review: null, error: null, last: quiet ? { ...pair.last!, at: last.at } : last }
      if (report.failed) await failed(patch)
      else await this.change(id, { ...patch, failures: 0, nextAt: now() + pair.minutes * MINUTE })
    } catch (e) {
      if (signal.aborted) return void await this.change(id, { error: pair.review ? null : 'It was cancelled. What was synced until then stays, the rest follows with the next sync.', nextAt: now() + pair.minutes * MINUTE })
      if (e instanceof NeedsReview) return void await this.change(id, { review: e.message, error: null })
      // Logging in again is enough, that is no reason to wait longer.
      if (e instanceof LoggedOut) return void await this.change(id, { error: e.message, nextAt: 0 })
      await failed({ error: (e as Error).message })
    }
  }

  cancel(id: string) { this.aborts.get(id)?.abort() }

  async pause(id: string, paused: boolean) {
    await this.change(id, { paused, ...(paused ? {} : { nextAt: 0, failures: 0 }) })
    if (paused) this.cancel(id)
  }
  setMinutes(id: string, minutes: number) { return this.change(id, { minutes, nextAt: minutes ? this.deps.now() + minutes * MINUTE : 0 }) }

  /** The local pod got another address: both folders are compared as if for the first time. */
  async rebase(id: string, url: (local: string) => string) {
    const pair = this.list.find((p) => p.id === id)
    if (!pair) return
    const at = (s: PairSide) => (s.local === undefined ? s : { ...s, url: url(s.local) })
    const free = await this.deps.lock(CHANGES, false, async () => {
      await new DbState(this.deps.db, id).reset()
      await this.change(id, { a: at(pair.a), b: at(pair.b), review: MOVED })
    })
    if (!free) throw new Error(BUSY)
  }

  /** Forget the pair. Nothing in either pod changes. */
  async remove(id: string) {
    this.cancel(id)
    // After a run that is still going on, so that it cannot write its state again.
    await this.deps.lock(`dk-sync-${id}`, true, async () => {
      await this.deps.db.del('pairs', id)
      await new DbState(this.deps.db, id).reset()
    })
    this.list = this.list.filter((p) => p.id !== id)
    this.emit()
  }

  /** Runs what is due, one pair after the other. Called every few seconds. */
  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await this.load()
      for (const p of this.list) {
        if (p.paused || p.review || !p.minutes || p.nextAt > this.deps.now()) continue
        const f = this.folders(p)
        if ('wait' in f) continue
        await this.run(p.id)
      }
    } finally {
      this.busy = false
    }
  }

  /** The Mac is online again: do not wait out the pause after failures. */
  async retry() {
    for (const p of this.list) if (p.failures && !p.paused) await this.change(p.id, { nextAt: 0 })
    await this.tick()
  }
}

/** The browser's own locks work across windows of the same address. */
export const browserLock: Deps['lock'] = (name, wait, work) =>
  navigator.locks.request(name, { ifAvailable: !wait }, async (lock) => {
    if (!lock) return false
    await work()
    return true
  })

export type { SideName }
