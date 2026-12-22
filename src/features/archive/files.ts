/** Files dropped from Finder: asked first, then written to the folder they were dropped on. No app state in here. */
import { addOnly, type Fetch } from './guard'
import { files, plainPath, type Question } from './consent'
import { nameOf } from './names'
import { anyone, readersOf, whoText, type Readers } from './rules'

export interface Uploaded {
  copied: string[]
  /** A file of that name was there before. It was not changed. */
  present: string[]
  failed: { name: string; error: string }[]
}

export function uploadQuestion(list: Pick<File, 'name'>[], folder: string, readers: Readers): Question {
  const names = list.length > 1 && `${list.slice(0, 10).map((f) => plainPath(f.name)).join(', ')}${list.length > 10 ? ` and ${list.length - 10} more` : ''}.`
  const others = anyone(readers) && `Files in ${nameOf(folder)} can be read by ${whoText(readers)}.`
  return {
    title: `Upload ${list.length === 1 ? plainPath(list[0].name) : files(list.length)} into ${nameOf(folder)}?`,
    detail: [names, others].filter(Boolean).join(' ') || undefined,
    address: folder,
    yes: 'Upload',
  }
}

export function nameRefused(name: string): string | null {
  if (!name.trim() || name === '.' || name === '..' || /[\\/\p{Cc}]/u.test(name)) return 'This name is not allowed.'
  // Servers read these as rules or descriptions of another file.
  if (/\.(acl|acr|meta)$/i.test(name)) return 'Files that hold access rules or metadata cannot be uploaded this way.'
  return null
}

/** WebKit does not know these; without a type the pod could not show them. */
const TYPES: Record<string, string> = { ttl: 'text/turtle', n3: 'text/n3', nt: 'application/n-triples', jsonld: 'application/ld+json', md: 'text/markdown' }
const typeOf = (f: File) => f.type || TYPES[f.name.split('.').pop()!.toLowerCase()] || 'application/octet-stream'

/**
 * `folder` and `session` are fixed when the files are dropped. Whatever the window shows by the time
 * somebody answers, nothing is written anywhere else.
 */
export async function uploadDropped(
  list: File[],
  folder: string,
  session: Fetch,
  owner: string,
  options: { ask: (q: Question) => Promise<void>; signal: AbortSignal; onProgress?: (done: number, total: number) => void },
): Promise<Uploaded> {
  const { signal } = options
  const { readers } = await readersOf(folder, [], session, owner, signal)
  await options.ask(uploadQuestion(list, folder, readers))
  const { fetch } = addOnly(folder, session, signal)
  // A PUT would make the folder again if somebody deleted it meanwhile.
  const there = await fetch(folder, { method: 'HEAD' })
  if (!there.ok) throw new Error(there.status === 404 || there.status === 410 ? 'The folder is not there any more.' : `The folder cannot be opened: ${there.status} ${there.statusText}`.trim())
  const out: Uploaded = { copied: [], present: [], failed: [] }
  for (const [i, f] of list.entries()) {
    options.onProgress?.(i, list.length)
    const no = nameRefused(f.name)
    if (no) { out.failed.push({ name: f.name, error: no }); continue }
    try {
      const r = await fetch(folder + encodeURIComponent(f.name), { method: 'PUT', headers: { 'content-type': typeOf(f), 'if-none-match': '*' }, body: f })
      if (r.ok) out.copied.push(f.name)
      else if (r.status === 412) out.present.push(f.name)
      else out.failed.push({ name: f.name, error: `${r.status} ${r.statusText}`.trim() })
    } catch (e) {
      out.failed.push({ name: f.name, error: signal.aborted ? 'cancelled' : (e as Error).message })
    }
  }
  return out
}
