/** Who can read a file, and whether a copy could be read by more people than its original. */
import { anyone, readersIn, type Readers } from '../archive/rules'
import { missing, parentOf, type Fetch } from './login'

export { anyone, whoText, type Readers } from '../archive/rules'

const unknown = (): Readers => ({ everyone: false, loggedIn: false, others: new Set(), unknown: true })

/** Reads access rules through `fetch` and keeps those of folders for one run. */
export class Access {
  private seen = new Map<string, Promise<Readers | null>>()
  constructor(private fetch: Fetch, private owners: Set<string>) {}

  /** The rules of `url` itself, or what a folder hands down. `null`: it has none. */
  private own(url: string, inherited: boolean): Promise<Readers | null> {
    const look = async () => {
      const acl = `${url}.acl`
      const r = await this.fetch(acl, { headers: { accept: 'text/turtle' } })
      if (missing(r)) return null
      return r.ok ? this.in(await r.text(), acl, inherited) : unknown()
    }
    if (!url.endsWith('/')) return look()
    const key = `${inherited ? 'd' : 'o'} ${url}`
    const known = this.seen.get(key)
    if (known) return known
    const found = look()
    this.seen.set(key, found)
    found.catch(() => this.seen.delete(key))
    return found
  }

  /** The owners of both pods are not "others". */
  in(text: string, acl: string, inherited = false): Readers {
    const r = readersIn(text, acl, '', inherited)
    r.others = new Set([...r.others].filter((o) => !this.owners.has(o)))
    return r
  }

  /** The rules `acl` were written. */
  changed(acl: string) {
    for (const k of ['d', 'o']) this.seen.delete(`${k} ${acl.slice(0, -4)}`)
  }

  /** Who can read `url`, and which address has the rules that say so. */
  async readers(url: string): Promise<{ readers: Readers; from: string }> {
    for (let at = url; ;) {
      const own = await this.own(at, at !== url)
      if (own) return { readers: own, from: at }
      const up = parentOf(at)
      // No rules anywhere: a server with another kind of access control.
      if (up === at) return { readers: unknown(), from: at }
      at = up
    }
  }
}

/** Those who can read the copy but not the original, or null. `moved`: how an address in the rules of the original reads in the copy. */
export function widened(original: Readers, copy: Readers, moved: (id: string) => string = (x) => x): Readers | null {
  if (original.everyone) return null
  const known = new Set([...original.others].flatMap((o) => [o, moved(o)]))
  const more: Readers = {
    everyone: copy.everyone,
    loggedIn: copy.loggedIn && !original.loggedIn,
    others: new Set(original.loggedIn ? [] : [...copy.others].filter((o) => !known.has(o))),
    unknown: copy.unknown,
  }
  return anyone(more) ? more : null
}
