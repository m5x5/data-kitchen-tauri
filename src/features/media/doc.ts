/**
 * The media pages' own document (media.json in the app's config folder): favourites, feeds,
 * weather place, clocks, calendars, search engines, volume. It stays on this Mac; nothing in it is
 * written to a pod or a shared list.
 */
import { useEffect, useState } from 'preact/hooks'
import { backend, inTauri } from '../../backend'
import { store } from '../../store'
import { normalizeDoc, type MediaDoc } from './model'

let doc: MediaDoc | null = null
let loading: Promise<MediaDoc> | null = null
let loadError: string | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function loadDoc(): Promise<MediaDoc> {
  loading ??= (async () => {
    try {
      const raw = inTauri ? await backend.invoke('store_read', { name: 'media' }) : JSON.parse(localStorage.getItem('dk-doc-media') ?? 'null')
      doc = normalizeDoc(raw)
      loadError = null
    } catch (e) {
      // Work with defaults, but never save them over a file that could not be read.
      loadError = String((e as Error)?.message ?? e)
      doc = normalizeDoc(null)
    }
    emit()
    return doc
  })()
  return loading
}

let timer: ReturnType<typeof setTimeout> | undefined
export function updateDoc(change: (d: MediaDoc) => Partial<MediaDoc>): void {
  if (!doc) { void loadDoc().then(() => updateDoc(change)); return }
  doc = { ...doc, ...change(doc) }
  emit()
  clearTimeout(timer)
  timer = setTimeout(save, 200)
}

async function save() {
  if (loadError) return store.toast('error', `Your change is not saved: the media settings could not be read (${loadError}).`)
  try {
    if (inTauri) await backend.invoke('store_write', { name: 'media', value: doc })
    else localStorage.setItem('dk-doc-media', JSON.stringify(doc))
  } catch (e) {
    store.toast('error', `Could not save: ${(e as Error)?.message ?? e}`)
  }
}

/** null until the document is loaded. */
export function useDoc(): MediaDoc | null {
  const [, force] = useState(0)
  useEffect(() => {
    const f = () => force((n) => n + 1)
    subs.add(f)
    void loadDoc().then(f)
    return () => { subs.delete(f) }
  }, [])
  return doc
}

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
