/** Resources open in external editors: state, uploads on save, conflicts. */
import { useEffect, useReducer } from 'preact/hooks'
import { backend, inTauri } from '../../backend'
import { isInternal } from '../../core/uri'
import { mash, routedFetch } from '../../solid'
import { store } from '../../store'
import { tabs } from '../../tabs'
import { openPage } from '../../ui/App'
import { download, overwrite, saveCopy, sha256, upload, type Conflict, type Content, type Edit, type SyncDeps, type SyncResult } from './sync'

export interface EditorApp { name: string; path: string }
export interface OpenEdit extends Edit {
  state: 'open' | 'uploading' | 'uploaded' | 'conflict' | 'error' | 'unsent'
  message?: string
  conflict?: Conflict
  /** What is on the server, for the conflict dialog (null: deleted). */
  server?: { data: Uint8Array; etag: string | null } | null
  mine?: Content
}

let apps: EditorApp[] = []
let edits: OpenEdit[] = []
let dialogFor: string | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
export function useEdits() {
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => { const f = () => force(0); subs.add(f); force(0); return () => { subs.delete(f) } }, [])
  return { apps, edits, dialog: edits.find((e) => e.id === dialogFor && e.state === 'conflict') ?? null }
}
export const editors = () => apps
export const showConflict = (id: string | null) => { dialogFor = id; emit() }

const deps: SyncDeps = { fetch: (u, i) => routedFetch()(u, i), hash: sha256 }

export function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
export const fromBase64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0))

const patch = (id: string, p: Partial<OpenEdit>) => { edits = edits.map((e) => (e.id === id ? { ...e, ...p } : e)); emit() }
const get = (id: string) => edits.find((e) => e.id === id)
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function content(id: string): Promise<Content> {
  const r = await backend.invoke<{ dataBase64: string; hash: string }>('edit_read', { id })
  return { data: fromBase64(r.dataBase64), hash: r.hash }
}

export async function changeApps(cmd: 'editors_list' | 'editor_add' | 'editor_remove' | 'editor_rename', args: Record<string, unknown> = {}) {
  try { apps = await backend.invoke<EditorApp[]>(cmd, args) } catch (e) { store.toast('error', text(e)) }
  emit()
}

export function openEditorSettings() {
  openPage('kitchen:settings')
  setTimeout(() => document.getElementById('editors')?.scrollIntoView({ block: 'center' }), 60)
}

export async function editResource(uri: string, app: EditorApp | undefined): Promise<void> {
  if (!app) return openEditorSettings()
  const open = edits.find((e) => e.uri === uri)
  try {
    if (open) return await backend.invoke('edit_launch', { id: open.id })
    const res = await download(uri, deps)
    if (!res) throw new Error('There is nothing at this address (404).')
    const name = decodeURIComponent(new URL(uri).pathname.split('/').pop() || '')
    const e = await backend.invoke<Edit>('edit_open', { uri, name, editor: app.path, contentType: res.contentType, etag: res.etag, dataBase64: toBase64(res.data) })
    edits = [...edits, { ...e, state: 'open' }]
    emit()
    store.toast('info', `Opened in ${app.name}. Changes are uploaded when you save.`)
  } catch (e) { store.toast('error', `Could not edit ${uri}: ${text(e)}`, 8000) }
}

/** SolidOS keeps a copy of the document: drop it, and redraw the page if it is on screen. */
function refresh(uri: string) {
  try { mash.kb.fetcher.unload(mash.$rdf.sym(uri)) } catch { /* not loaded */ }
  const cur = tabs.current?.history.current
  if (cur && !isInternal(cur) && cur.replace(/#.*$/, '') === uri) tabs.reload()
}

async function settle(e: OpenEdit, c: Content, r: SyncResult): Promise<void> {
  if (r.ok) {
    const view = await backend.invoke<Edit>('edit_synced', { id: e.id, hash: r.hash, etag: r.etag })
    patch(e.id, { ...view, state: 'uploaded', message: undefined, conflict: undefined, server: undefined, mine: undefined })
    if (dialogFor === e.id) dialogFor = null
    store.toast('success', `Uploaded ${e.fileName}`)
    refresh(e.uri)
    return
  }
  if ('error' in r) {
    patch(e.id, { state: 'error', message: r.error })
    store.toast('error', `${e.fileName} was not uploaded. ${r.error}`, 8000)
    return
  }
  const server = await download(e.uri, deps).catch(() => undefined)
  if (server === undefined) return void patch(e.id, { state: 'error', message: 'The resource changed on the server, but its current version could not be loaded.' })
  dialogFor = e.id
  patch(e.id, { state: 'conflict', conflict: server ? r.conflict : { kind: 'deleted' }, server, mine: c })
}

const running = new Map<string, boolean>()
/** Upload the file as it is now. A save during an upload is uploaded right after it. */
export async function push(id: string): Promise<void> {
  if (running.has(id)) return void running.set(id, true)
  running.set(id, false)
  try {
    do {
      running.set(id, false)
      const e = get(id)
      if (!e) return
      const c = await content(id)
      patch(id, { state: 'uploading', message: undefined })
      await settle(e, c, await upload(e, c, deps))
    } while (running.get(id) && get(id)?.state === 'uploaded')
  } catch (e) {
    patch(id, { state: 'error', message: text(e) })
  } finally {
    running.delete(id)
  }
}

export async function resolveConflict(id: string, how: 'mine' | 'server' | 'copy'): Promise<void> {
  const e = get(id)
  if (!e?.mine || running.has(id)) return
  running.set(id, false)
  try {
    const mine = await content(id) // saved again since the dialog opened: use the newest
    if (how === 'mine') return await settle(e, mine, await overwrite(e, mine, e.server ?? null, deps))
    const copy = how === 'copy' ? await saveCopy(e, mine, deps) : null
    const now = await download(e.uri, deps)
    dialogFor = null
    if (!now) {
      await backend.invoke('edit_close', { id, discard: true })
      edits = edits.filter((x) => x.id !== id)
      emit()
    } else {
      const view = await backend.invoke<Edit>('edit_replace', { id, dataBase64: toBase64(now.data), etag: now.etag })
      patch(id, { ...view, state: 'open', conflict: undefined, server: undefined, mine: undefined, message: undefined })
    }
    store.toast('success', copy ? `Your version was saved as ${decodeURIComponent(copy.split('/').pop()!)}` : `${e.fileName} has the server's version again. Reopen it in the editor to see it.`, 7000)
  } catch (err) {
    store.toast('error', text(err), 8000)
  } finally {
    running.delete(id)
  }
}

export async function closeEdit(id: string, discard = false): Promise<void> {
  try {
    await backend.invoke('edit_close', { id, discard })
    edits = edits.filter((e) => e.id !== id)
    emit()
  } catch (e) { store.toast('error', text(e)) }
}
export const relaunch = (id: string) => backend.invoke('edit_launch', { id }).catch((e) => store.toast('error', text(e)))

export async function init(): Promise<void> {
  if (!inTauri) return
  await changeApps('editors_list')
  const old = await backend.invoke<Edit[]>('edit_list').catch(() => [])
  edits = old.map((e) => ({ ...e, state: e.changed ? 'unsent' : 'open' }))
  emit()
  const unsent = old.filter((e) => e.changed).length
  if (unsent) store.toast('info', `${unsent} edited file${unsent > 1 ? 's were' : ' was'} not uploaded yet. See Tools → External edits.`, 9000)
  await backend.on<string>('edit-changed', (id) => void push(id))
}
