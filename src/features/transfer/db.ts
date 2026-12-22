/**
 * Where syncs are kept between starts: an IndexedDB database of its own. It belongs to the address of
 * the app's page, so a dev window and the released app have separate lists.
 */
export type Table = 'pairs' | 'state' | 'base' | 'checks'

export interface Db {
  get<T>(table: Table, key: string): Promise<T | undefined>
  put(table: Table, key: string, value: unknown): Promise<void>
  del(table: Table, key: string): Promise<void>
  all<T>(table: Table): Promise<T[]>
  /** Delete every key that starts with `prefix`. */
  clear(table: Table, prefix: string): Promise<void>
}

export class MemoryDb implements Db {
  private tables: Record<Table, Map<string, unknown>> = { pairs: new Map(), state: new Map(), base: new Map(), checks: new Map() }
  async get<T>(t: Table, k: string) { return structuredClone(this.tables[t].get(k)) as T | undefined }
  async put(t: Table, k: string, v: unknown) { this.tables[t].set(k, structuredClone(v)) }
  async del(t: Table, k: string) { this.tables[t].delete(k) }
  async all<T>(t: Table) { return structuredClone([...this.tables[t].values()]) as T[] }
  async clear(t: Table, prefix: string) { for (const k of [...this.tables[t].keys()]) if (k.startsWith(prefix)) this.tables[t].delete(k) }
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })

export class BrowserDb implements Db {
  private open: Promise<IDBDatabase> | null = null
  constructor(private name = 'dk-transfer') {}

  private db(): Promise<IDBDatabase> {
    if (this.open) return this.open
    const r = indexedDB.open(this.name, 1)
    r.onupgradeneeded = () => { for (const t of ['pairs', 'state', 'base', 'checks']) r.result.createObjectStore(t) }
    this.open = done(r)
    this.open.then((db) => { db.onclose = () => { this.open = null } }, () => { this.open = null })
    return this.open
  }
  private async read<T>(t: Table, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return done(f((await this.db()).transaction(t).objectStore(t)))
  }
  /** Resolves when it is stored, not only accepted. */
  private async write(t: Table, f: (s: IDBObjectStore) => void): Promise<void> {
    const tx = (await this.db()).transaction(t, 'readwrite')
    const stored = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('could not be stored')) })
    f(tx.objectStore(t))
    return stored
  }
  get<T>(t: Table, k: string) { return this.read<T | undefined>(t, (s) => s.get(k)) }
  put(t: Table, k: string, v: unknown) { return this.write(t, (s) => s.put(v, k)) }
  del(t: Table, k: string) { return this.write(t, (s) => s.delete(k)) }
  all<T>(t: Table) { return this.read<T[]>(t, (s) => s.getAll()) }
  clear(t: Table, prefix: string) { return this.write(t, (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) }
}
