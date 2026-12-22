/**
 * A pod can have two addresses that do not look alike (its own and one through a proxy). Then a "copy" is
 * the original, and removing one removes both. To find out, an empty file with a name of its own is put
 * into one folder for a moment, and looked for in the other.
 *
 * The address is stored before the file is made. If the app ends in between, exactly that file is removed
 * at a later start. Files are never removed because of what their name looks like.
 */
import { crawl, isEmptyFolder } from 'zeroth-pod/src/crawl.ts'
import type { Db } from './db'
import { isStrong, LOOK, LoggedOut, missing, overlap, versionOf, type Login } from './login'

/** Such a file is nobody's document, also when another window or app has just made it. */
export const isCheckFile = (address: string) => /(^|\/)data-kitchen-check-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/.test(address)

export type Lock = (name: string, wait: boolean, work: () => Promise<void>) => Promise<boolean>
interface Made { url: string; webId: string }
interface Folder { url: string; login: Login }

export class SamePlace extends Error {
  constructor() { super('These two addresses lead to the same folder, or one is inside the other.') }
}

/** A folder could not be looked at. That is not the same as: nothing is in it. */
class Unclear extends Error {}

/** Between reading a file and changing it, somebody else can edit it. Only the server can notice that. */
export class UnsafeServer extends Error {
  constructor(url: string) { super(`${new URL(url).host} changes and deletes files even if they were changed a moment before, so somebody's edit could be lost. Nothing is replaced, removed or synced there.`) }
}

export class Checks {
  /** Server → whether it refuses a change whose condition is not met. Asked once until the app ends. */
  private refuses = new Map<string, boolean>()

  constructor(private db: Db, private lock: Lock) {}

  /** Undefined: not known yet. */
  safe(url: string): boolean | undefined { return this.refuses.get(new URL(url).origin) }

  /** Throws when the server of `at` does not keep to conditions, or when that cannot be found out. */
  async conditions(at: Folder, signal: AbortSignal): Promise<void> {
    if (this.safe(at.url) === undefined && (await this.during(at, signal, async () => true)) === null) throw new Error(`This login may not write to ${at.url}`)
    if (!this.safe(at.url)) throw new UnsafeServer(at.url)
  }

  /** Three changes of the check file that a server has to refuse. One that deletes it instead has answered, too. */
  private async ask(at: Folder, url: string, signal: AbortSignal): Promise<void> {
    if (this.safe(url) !== undefined) return
    const type = { 'content-type': 'text/plain' }
    const wrong = { 'if-match': '"data-kitchen-no-such-version"' }
    for (const init of [{ method: 'PUT', headers: { ...type, 'if-none-match': '*' }, body: '' }, { method: 'PUT', headers: { ...type, ...wrong }, body: '' }, { method: 'DELETE', headers: wrong }]) {
      const { status } = await at.login.fetch(url, { ...init, signal })
      if (status === 412) continue
      if (status >= 500 || [401, 403, 429].includes(status)) throw new Error(`${new URL(url).host} answered ${status}, so it is not known whether it protects files that were just changed.`)
      return void this.refuses.set(new URL(url).origin, false)
    }
    this.refuses.set(new URL(url).origin, true)
  }

  /** Runs `look` while the file is in `at`. Null: this login may not write there. */
  private async during<T>(at: Folder, signal: AbortSignal, look: (name: string) => Promise<T>): Promise<T | null> {
    const name = `data-kitchen-check-${crypto.randomUUID()}.txt`
    const url = at.url + name
    let result: T | null = null
    await this.lock(`dk-check-${url}`, true, async () => {
      await this.db.put('checks', url, { url, webId: at.login.webId } satisfies Made)
      const made = await at.login.fetch(url, { method: 'PUT', headers: { 'content-type': 'text/plain', 'if-none-match': '*' }, body: '', signal })
      if (!made.ok) {
        // After an error of the server the file may exist all the same.
        if (made.status < 500) await this.db.del('checks', url)
        if ([401, 403, 405].includes(made.status)) return
        throw new Error(`Nothing can be written to ${at.url} (${made.status}).`)
      }
      try {
        result = await look(name)
        await this.ask(at, url, signal)
      } finally {
        // Without the signal: it is removed after a cancel, too.
        const gone = await at.login.fetch(url, { method: 'DELETE' }).catch(() => null)
        if (!gone || (!gone.ok && !missing(gone))) throw new Error(`The empty check file ${url} could not be removed. Data Kitchen tries again at the next start or login.`)
        await this.db.del('checks', url)
      }
    })
    return result
  }

  /** Is there a file at `url`? Only 404 and 410 mean no: any other answer leaves it open. */
  private async exists(url: string, login: Login, signal: AbortSignal): Promise<boolean> {
    const r = await login.fetch(url, { method: 'HEAD', signal })
    if (r.ok) return true
    if (missing(r)) return false
    throw new Unclear(`${new URL('.', url).href} answered ${r.status}, so it is not known what is in it.`)
  }

  /**
   * The path of `at` on the server of `folder`, if that lies in or around `folder` and the login answers it.
   * After null the caller asks for `folder` itself at once, which throws if the login has ended.
   */
  private mapped(folder: Folder, at: string): string | null {
    const url = new URL(folder.url).origin + new URL(at).pathname
    return overlap(folder.url, url) && (folder.login.answers?.(url) ?? true) ? url : null
  }

  /** For a copy: is `at` the folder `from`? `at` exists. False: it could not be found out. */
  async apart(at: Folder, from: Folder, signal: AbortSignal): Promise<boolean> {
    const same = await this.during(at, signal, async (name) => {
      try {
        const mapped = this.mapped(from, at.url)
        if (mapped && (await this.exists(mapped + name, from.login, signal))) return true
        return await this.exists(from.url + name, from.login, signal)
      } catch (e) {
        if (e instanceof Unclear) return null
        throw e
      }
    })
    if (same) throw new SamePlace()
    return same === false
  }

  /** Is a file called `name` in `folder` or anywhere below it? It was put into `at`. Throws when a folder could not be looked at. */
  private async holds(folder: Folder, name: string, at: string, signal: AbortSignal): Promise<boolean> {
    const { url, login } = folder
    const mapped = this.mapped(folder, at)
    if (mapped && (await this.exists(mapped + name, login, signal))) return true
    if (missing(await login.fetch(url, { method: 'HEAD', signal }))) return false
    let unread: Error | null = null
    const onError = (u: string, e: Error) => {
      // Deleted between the listing and now. Everything else can hide the file.
      if (/^(404|410)\b/.test(e.message)) return
      unread ??= e instanceof LoggedOut ? e : new Unclear(`${u} could not be read (${e.message}), so it is not known what is in it.`)
    }
    for await (const r of crawl(url, { fetch: login.fetch, acls: false, signal, onError, exclude: (u) => !u.endsWith('/') && !u.endsWith(`/${name}`) })) if (r.url.endsWith(`/${name}`)) return true
    if (unread) throw unread
    return false
  }

  /**
   * Before originals are removed: the first of `others` that is `from`, or lies in it, or has it inside,
   * under whatever address. With `single` only one file of `from` counts, not the folders in it.
   */
  async meets(from: Folder, single: boolean, others: Folder[], signal: AbortSignal): Promise<Folder | null> {
    const there: Folder[] = []
    for (const x of others) if (!missing(await x.login.fetch(x.url, { method: 'HEAD', signal }))) there.push(x)
    if (!there.length) return null
    const cannot = (url: string) => new Error(`This login may not write to ${url}`)
    const around = await this.during(from, signal, async (name) => {
      for (const x of there) if (await this.holds(x, name, from.url, signal)) return { hit: x }
      return { hit: null }
    })
    if (!around) throw cannot(from.url)
    if (around.hit || single) return around.hit
    for (const x of there) {
      const inside = await this.during(x, signal, (name) => this.holds(from, name, x.url, signal))
      if (inside === null) throw cannot(x.url)
      if (inside) return x
    }
    return null
  }

  /**
   * For a sync: is one folder the other, or anywhere inside it? Looks through all folders of both sides.
   * A folder that does not exist yet is created, as the sync would do; if it is refused, it is removed again.
   */
  async separate(a: Folder, b: Folder, signal: AbortSignal): Promise<void> {
    for (const [at, other] of [[a, b], [b, a]]) {
      const isNew = missing(await at.login.fetch(at.url, { method: 'HEAD', signal }))
      const same = await this.during(at, signal, (name) => this.holds(other, name, at.url, signal))
      if (same === null) throw new Error(`This login may not write to ${at.url}`)
      if (same) {
        // Not every server refuses to delete a folder that somebody has put something into meanwhile.
        if (isNew && (await isEmptyFolder(at.login.fetch, at.url).catch(() => false))) await at.login.fetch(at.url, { method: 'DELETE' }).catch(() => {})
        throw new SamePlace()
      }
    }
  }

  /** Removes what an earlier run of the app left behind. */
  async sweep(loginAs: (webId: string) => Login): Promise<void> {
    for (const { url, webId } of await this.db.all<Made>('checks')) {
      // Whoever has the lock is using the file right now.
      await this.lock(`dk-check-${url}`, false, async () => {
        if (!(await this.db.get('checks', url))) return
        const { fetch } = loginAs(webId)
        const r = await fetch(url, { headers: LOOK })
        if (!r.ok && !missing(r)) return
        // If somebody wrote something into it, it is theirs now.
        if (r.ok && !(await r.text())) {
          const version = versionOf(r)
          const gone = await fetch(url, { method: 'DELETE', headers: version.startsWith('"') ? { 'if-match': version } : {} })
          if (!gone.ok && !missing(gone)) return
        }
        await this.db.del('checks', url)
      }).catch(() => {}) // not logged in or not reachable now: next time
    }
  }
}
