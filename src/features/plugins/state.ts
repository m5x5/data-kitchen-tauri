/** The live menus and catalog: loading, validated saves, undo, restore defaults. */
import { useEffect, useReducer } from 'preact/hooks'
import { store } from '../../store'
import { routedFetch } from '../../solid'
import { CATALOG, COMMANDS, MAIN_MENU, MORE_MENU, shipped, storagePath, UI_SHAPES } from './files'
import { UiModel, type Snapshot } from './model'
import { DK, graphOf, parseTurtle, portable } from './rdf'
import { macStorage, podFolder, podStorage, type Storage } from './storage'
import type { Problem, Validator } from './shacl'

export const TABS = MAIN_MENU + '#Tabs'
export const BAR = MAIN_MENU + '#Bar'
export const MORE = MORE_MENU + '#More'
export const AVAILABLE = CATALOG + '#Available'
/** The three places plugins can be put, as on Data Kitchen's Customize page. */
export const PLACES = [
  { iri: TABS, title: 'Menus', hint: 'The row under the address bar' },
  { iri: BAR, title: 'Quick buttons', hint: 'Icons at the right end of the row' },
  { iri: MORE, title: 'Hamburger menu', hint: 'Behind the ☰ button' },
] as const
const EDITABLE = [MAIN_MENU, MORE_MENU, CATALOG]
const SHELL = DK + 'ui-data/data-kitchen-shell.ttl'

export interface Prefs {
  /** Folder on a pod that holds the files, or empty for this Mac. */
  folder: string
  bar: boolean
  /** Fetch the icons of web apps (once each, without cookies). */
  icons: boolean
}

let shapes: Promise<Validator> | null = null
/** The validator for menus and plugins, loaded when something is first saved. */
export function uiValidator(): Promise<Validator> {
  shapes ??= import('./shacl').then(({ validator }) => validator(graphOf(parseTurtle(shipped(UI_SHAPES)!, UI_SHAPES).statements)))
  return shapes
}
const problemKey = (p: Problem) => `${p.node.startsWith('_:') ? '_' : p.node}|${p.path}|${p.constraint}`

class PluginState {
  model: UiModel | null = null
  prefs: Prefs = { folder: '', bar: true, icons: true }
  /** Why the user's own files are not shown (the shipped ones are). Editing is off then. */
  error: string | null = null
  saving = false
  private storage: Storage = macStorage
  private saved = new Map<string, string>()
  private problems: Set<string> | null = null
  private undoStack: { label: string; before: Snapshot }[] = []
  private redoStack: { label: string; before: Snapshot }[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private subs = new Set<() => void>()
  version = 0

  subscribe(fn: () => void): () => void {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }
  emit(): void {
    this.version++
    this.subs.forEach((f) => f())
  }

  async init(): Promise<void> {
    try {
      const p = JSON.parse((await macStorage.read('prefs.json')) ?? '{}')
      this.prefs = { folder: typeof p.folder === 'string' ? p.folder : '', bar: p.bar !== false, icons: p.icons !== false }
    } catch { /* unreadable preferences: the defaults */ }
    if (!this.prefs.folder) return this.load()
    // The pod needs the login: show the last copy on this Mac until it is there.
    await this.load()
    this.error = `Waiting for ${this.prefs.folder}`
    this.emit()
    if (store.auth.busy) await new Promise<void>((done) => { const off = store.subscribe(() => { if (!store.auth.busy) { off(); done() } }) })
    let user = store.auth.webId
    await this.reload()
    store.subscribe(() => {
      if (store.auth.busy || store.auth.webId === user) return
      user = store.auth.webId
      if (this.error) void this.reload()
    })
  }

  async savePrefs(patch: Partial<Prefs>): Promise<void> {
    this.prefs = { ...this.prefs, ...patch }
    this.emit()
    await macStorage.write('prefs.json', JSON.stringify(this.prefs, null, 1)).catch((e) => store.toast('error', `Could not save: ${e}`))
  }

  /** Read the files; a missing one starts as a copy of the shipped default. */
  private async load(from: Storage = macStorage): Promise<void> {
    const docs: Record<string, string> = { [COMMANDS]: shipped(COMMANDS)! }
    const fresh: string[] = []
    try {
      for (const uri of EDITABLE) {
        const text = await from.read(storagePath(uri)!)
        if (text === null) fresh.push(uri)
        docs[uri] = text ?? (from !== macStorage ? await macStorage.read(storagePath(uri)!) : null) ?? shipped(uri)!
      }
      const model = UiModel.from(docs)
      await this.addManifests(model, from)
      for (const uri of fresh) await from.write(storagePath(uri)!, from === macStorage ? docs[uri] : await portable(uri, docs[uri]))
      this.model = model
      this.error = null
      this.storage = from
    } catch (e) {
      this.error = (e as Error).message ?? String(e)
      if (!this.model) {
        this.model = UiModel.from({ [COMMANDS]: shipped(COMMANDS)!, ...Object.fromEntries(EDITABLE.map((u) => [u, shipped(u)!])) })
        await this.addManifests(this.model, null)
      }
    }
    this.undoStack = []
    this.redoStack = []
    this.saved.clear()
    for (const d of this.savable()) this.saved.set(d, await this.model.turtle(d))
    this.problems = null
    this.emit()
  }

  /** Menus may name a manifest file instead of a catalog entry. */
  private async addManifests(model: UiModel, from: Storage | null): Promise<void> {
    for (const uri of model.missingDocs()) {
      const text = (from && storagePath(uri) ? await from.read(storagePath(uri)!).catch(() => null) : null) ?? shipped(uri)
      if (text) model.addDoc(uri, text)
    }
  }
  private savable(): string[] {
    return this.model!.docs().filter((d) => d !== COMMANDS && storagePath(d))
  }

  reload(): Promise<void> {
    return this.enqueue(() => this.load(this.prefs.folder ? podStorage(this.prefs.folder, routedFetch()) : macStorage))
  }

  /** Write the shipped files over ones that cannot be read (Rust keeps the old ones as .bak). */
  startOver(): Promise<void> {
    return this.enqueue(async () => {
      for (const uri of EDITABLE) await macStorage.write(storagePath(uri)!, shipped(uri)!)
      await this.load()
    })
  }

  /** Move the files: to a pod folder (existing files there win), or back to this Mac. */
  async useFolder(input: string): Promise<void> {
    const folder = input ? podFolder(input) : ''
    await this.enqueue(async () => {
      if (!folder) {
        // Take the current state along.
        if (!this.error) for (const d of this.savable()) await macStorage.write(storagePath(d)!, this.saved.get(d)!)
        await this.load()
        if (this.error) throw new Error(this.error)
      } else {
        const before = this.error
        await this.load(podStorage(folder, routedFetch()))
        if (this.error) {
          const why = this.error
          this.error = before
          this.emit()
          throw new Error(why)
        }
      }
      await this.savePrefs({ folder })
    })
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn)
    this.queue = p.catch(() => {})
    return p
  }

  get canEdit(): boolean {
    return !!this.model && !this.error
  }
  get undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null
  }
  get redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null
  }

  /** Change the menus. Shown at once; validated and saved right after, taken back if that fails. */
  edit<T>(label: string, change: (m: UiModel) => T): { ok: true; value: T; saved: Promise<boolean> } | { ok: false; error: string } {
    if (!this.model || this.error) return { ok: false, error: this.error ?? 'The menus are still loading' }
    const before = this.model.snapshot()
    let value: T
    try {
      value = change(this.model)
    } catch (e) {
      this.model.restore(before)
      return { ok: false, error: (e as Error).message }
    }
    this.undoStack = [...this.undoStack.slice(-49), { label, before }]
    this.redoStack = []
    this.emit()
    return { ok: true, value, saved: this.save(before) }
  }

  undo(): string | null {
    return this.step(this.undoStack, this.redoStack)
  }
  redo(): string | null {
    return this.step(this.redoStack, this.undoStack)
  }
  private step(from: { label: string; before: Snapshot }[], to: { label: string; before: Snapshot }[]): string | null {
    if (!this.canEdit) return null
    const s = from.pop()
    if (!s) return null
    const now = this.model!.snapshot()
    to.push({ label: s.label, before: now })
    this.model!.restore(s.before)
    this.emit()
    void this.save(now)
    return s.label
  }

  /** Put the shipped menus (and, if asked, the shipped catalog) back. Can be undone. */
  restoreDefaults(withCatalog: boolean): { ok: boolean; error?: string } {
    const r = this.edit('Restore defaults', (m) => {
      const own = withCatalog ? EDITABLE : [MAIN_MENU, MORE_MENU]
      for (const uri of [...own, ...(withCatalog ? this.savable().filter((d) => !EDITABLE.includes(d) && shipped(d)) : [])]) m.replaceDoc(uri, shipped(uri)!)
      for (const uri of m.missingDocs()) if (shipped(uri)) m.addDoc(uri, shipped(uri)!)
    })
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  }

  private save(before: Snapshot): Promise<boolean> {
    return this.enqueue(async () => {
      this.saving = true
      this.emit()
      try {
        const m = this.model!
        const v = await uiValidator()
        const shell = parseTurtle(shipped(SHELL)!, SHELL).statements
        // Problems that were in the files before (edited by hand) do not block other changes.
        this.problems ??= new Set((await v.all([...before.statements, ...shell])).map(problemKey))
        const fresh = (await v.all([...m.graph.statements, ...shell])).filter((p) => !this.problems!.has(problemKey(p)))
        if (fresh.length) throw new Error(fresh.map((p) => `${m.has(p.node) ? m.entry(p.node).label + ': ' : ''}${p.message}`).slice(0, 3).join(' '))
        for (const d of this.savable()) {
          const text = await m.turtle(d)
          if (text === this.saved.get(d)) continue
          await this.storage.write(storagePath(d)!, this.storage === macStorage ? text : await portable(d, text))
          // The copy on this Mac is what shows while the pod cannot be reached.
          if (this.storage !== macStorage) await macStorage.write(storagePath(d)!, text).catch(() => {})
          this.saved.set(d, text)
        }
        return true
      } catch (e) {
        this.model!.restore(before)
        const at = this.undoStack.findIndex((u) => u.before === before)
        if (at !== -1) this.undoStack = this.undoStack.slice(0, at)
        store.toast('error', `Not saved: ${(e as Error).message}`, 9000)
        return false
      } finally {
        this.saving = false
        this.emit()
      }
    })
  }

  /** Wait until everything queued is saved (tests, leaving the app). */
  settled(): Promise<unknown> {
    return this.queue
  }
}

export const plugins = new PluginState()

export function usePlugins(): PluginState {
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => { const off = plugins.subscribe(() => force(0)); force(0); return () => { off() } }, [])
  return plugins
}

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
