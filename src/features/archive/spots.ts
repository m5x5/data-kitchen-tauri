/**
 * Places where SolidOS itself takes files: the photo of a contact, and the tools of a meeting.
 *
 * Only SolidOS knows the address it will write to, so it gets the drop at once, but its write is held
 * until somebody has said yes to that very address. SolidOS does not look whether the name is taken: a
 * file called "card" dropped on the photo of a profile would replace the profile. That is refused here.
 */
import { nameRefused, type Uploaded } from './files'
import { files, plainPath, type Question } from './consent'
import { anyone, readersOf, whoText } from './rules'
import type { Fetch } from './guard'
import { nameOf } from './names'

/** What is used of rdflib's fetcher, which SolidOS writes through. */
export interface Writer {
  webOperation: (method: string, target: unknown, options?: any) => Promise<any>
}

interface Held {
  url: string
  /** Lets SolidOS go on. Without it SolidOS waits forever, and shows no error of its own. */
  write: () => Promise<any>
}

type Catch = (method: string, target: unknown, options: any, go: (options: any) => Promise<any>) => Promise<any> | null
const catching = new WeakMap<Writer, { now: Catch | null }>()

function hold(writer: Writer): { now: Catch | null } {
  let state = catching.get(writer)
  if (!state) {
    state = { now: null }
    const s = state
    const inner = writer.webOperation
    writer.webOperation = function (method, target, options) {
      const go = (o: any) => inner.call(writer, method, target, o)
      return s.now?.(method, target, options, go) ?? go(options)
    }
    catching.set(writer, state)
  }
  return state
}

/** The element among `path` that has SolidOS's own drop handler for files. */
export function uploadSpot(path: EventTarget[]): Element | null {
  for (const t of path) {
    if ((t as Node).nodeType !== 1) continue
    const el = t as Element
    if (el.matches('img.mugshotImage, .meetingPane .meetingToolBarIcons')) return el
    if (el.localName === 'ul' && el.closest('.meetingPane')?.querySelector('ul') === el) return el // its tabs
  }
  return null
}

const folderOf = (url: string) => new URL('.', url).href

export interface Spot {
  writer: Writer
  login: (url: string) => { owner: string | null; fetch: Fetch }
  ask: (q: Question) => Promise<void>
  signal: AbortSignal
  /** How long SolidOS may take to read the files. */
  patience?: number
}

/** `drop` gives the files to SolidOS and says whether somebody took them. */
export async function handToSolidOS(list: File[], drop: () => boolean, { writer, login, ask, signal, patience = 5000 }: Spot): Promise<Uploaded & { folder: string }> {
  const state = hold(writer)
  if (state.now) throw new Error('Another file is being read. Drop it again.')
  const held: Held[] = []
  const sizes = list.map((f) => f.size)
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, patience)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      state.now = (method, target, options, go) => {
        const at = sizes.indexOf(options?.data?.byteLength)
        if (method !== 'PUT' || at < 0) return null
        sizes.splice(at, 1)
        const url = String((target as { uri?: string })?.uri ?? target)
        return new Promise((done, failed) => {
          held.push({ url, write: () => { const r = go({ ...options, headers: { ...options.headers, 'if-none-match': '*' } }); r.then(done, failed); return r } })
          if (!sizes.length) { clearTimeout(timer); resolve() }
        })
      }
      if (!drop()) { clearTimeout(timer); reject(new Error('This does not take files.')) }
    })
  } finally {
    state.now = null
  }
  signal.throwIfAborted()
  if (!held.length) throw new Error('SolidOS did not take this file.')

  const out: Uploaded & { folder: string } = { copied: [], present: [], failed: [], folder: folderOf(held[0].url) }
  const free: Held[] = []
  let readable = ''
  const looked = new Set<string>()
  for (const h of held) {
    const name = nameOf(h.url)
    const { owner, fetch } = login(h.url)
    if (!owner) throw new Error('Log in to this pod first.')
    const no = nameRefused(name)
    if (no) { out.failed.push({ name, error: no }); continue }
    const there = await fetch(h.url, { method: 'HEAD', signal, cache: 'no-cache' })
    if (there.ok) { out.present.push(name); continue }
    if (there.status !== 404 && there.status !== 410) { out.failed.push({ name, error: `${there.status} ${there.statusText}`.trim() }); continue }
    free.push(h)
    const folder = folderOf(h.url)
    if (looked.has(folder)) continue
    looked.add(folder)
    const { readers } = await readersOf(folder, [], fetch, owner, signal)
    if (anyone(readers)) readable ||= `Files in ${nameOf(folder)} can be read by ${whoText(readers)}.`
  }
  if (!free.length) return out
  await ask({
    title: `Upload ${free.length === 1 ? plainPath(nameOf(free[0].url)) : files(free.length)} into ${nameOf(out.folder)}?`,
    address: free.slice(0, 10).map((h) => h.url).join('\n') + (free.length > 10 ? `\nand ${free.length - 10} more` : ''),
    detail: `SolidOS then adds ${free.length === 1 ? 'it' : 'them'} to what is shown here.${readable && ` ${readable}`}`,
    yes: 'Upload',
  })
  for (const h of free) {
    const name = nameOf(h.url)
    try {
      await h.write()
      out.copied.push(name)
    } catch (e) {
      if ((e as { response?: Response }).response?.status === 412) out.present.push(name)
      else out.failed.push({ name, error: (e as Error).message })
    }
  }
  return out
}
