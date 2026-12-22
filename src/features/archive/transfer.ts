/** The two copies, on top of zeroth-pod's handoff.ts. Loaded on the first drag (it brings an RDF parser). */
/// <reference path="../../../../zeroth-pod/src/shims.d.ts" />
import { nameOf } from './names'
import { DamagedShare, offer, receive, type HandoffStatus, type Prover } from 'zeroth-pod/src/handoff.ts'
import { PARALLEL, crawl, parseLinks, pool } from 'zeroth-pod/src/crawl.ts'
import { containedResources } from 'zeroth-pod/src/rdf.ts'
import { ARCHIVE, addOnly, checkedShare, readOnly, type Fetch, type Plan } from './guard'
import { anyone, readersIn, readersOf, whoText, type Readers } from './rules'
import { files, plainPaths, type Question, plainItem, plainText } from './consent'

export { DamagedShare }

/** Files in the pod that do not have the access rules the archive has for them. Paths below the target. */
export interface Left {
  /** Written by this copy. */
  unprotected: string[]
  /** In the pod before this copy, perhaps from an earlier one that was interrupted. */
  bare: string[]
  readers: Readers
}

export type Report = Awaited<ReturnType<typeof receive>> & Left & {
  /** Rules that were not written because what they are for was in the pod before. */
  keptRules: string[]
  /** Left out of the share because they are damaged in the archive. Proven, unlike DamagedShare's. */
  missing: string[]
  /** What was dropped has no rules of its own, so those of the folder it was put in apply. */
  inherits: boolean
}

/** What copying in would do, for the question. */
export interface Incoming {
  folder: string
  files: number
  rules: number
  /** Rules that let somebody other than the owner read. */
  opening: number
  inherits: boolean
  /** Who reads what comes without rules; `null` if everything new gets rules from the archive. */
  readers: Readers | null
}

export { nameOf }

export function copyQuestion(q: Incoming): Question {
  const others = q.readers && anyone(q.readers)
  return {
    title: `Copy ${files(q.files)} from Pod Archive into ${nameOf(q.folder)}?`,
    detail: [
      q.inherits && inheritText(nameOf(q.folder)),
      others && `Files without rules of their own can be read by ${whoText(q.readers!)}.`,
      q.rules > 0 && `${q.rules} access ${q.rules === 1 ? 'rule comes' : 'rules come'} along${q.opening ? `, ${q.opening} of them for other readers than you` : ''}.`,
    ].filter(Boolean).join(' '),
    address: q.folder,
    yes: 'Copy',
  }
}

export const inheritText = (folder: string) => `What you dropped has no access rules of its own, so it takes on those of ${folder}.`

/** Pod Archive does not know who could read these files before, and others than the owner can read them now. */
export function unknownRules({ rules, rulesUnknown = [], copied, readers }: Pick<Report, 'rules' | 'rulesUnknown' | 'copied' | 'readers'>, folder: string): { warning?: string; list: { label: string; files: string[] }[] } {
  if (!anyone(readers) || !copied || (rules !== 'unknown' && !rulesUnknown.length)) return { list: [] }
  return {
    warning: rules === 'unknown'
      ? `Pod Archive does not know the original access rules. What was copied into ${folder} can now be read by ${whoText(readers)}. Check who should have access.`
      : `Pod Archive does not know the original access rules of the items listed below. ${folder} can be read by ${whoText(readers)}, so they may be too. Check who should have access.`,
    list: rulesUnknown.length ? [{ label: 'Original access rules not known:', files: plainPaths(rulesUnknown) }] : [],
  }
}

/** What was not copied, each with its reason. Counted are files, or rules when only those failed. */
export function failures({ items, missing }: Pick<Report, 'items' | 'missing'>): { count: string; list: { label: string; files: string[] }[] } {
  const all = items.filter((i) => i.status === 'failed' && !missing.includes(i.path))
  if (!all.length) return { count: '', list: [] }
  const docs = all.filter((i) => !i.path.endsWith('.acl')).length
  const shown = all.slice(0, 100).map((i) => `${plainItem(i.path)}: ${plainText(i.error ?? 'failed')}`)
  if (all.length > shown.length) shown.push(`and ${all.length - shown.length} more`)
  return { count: docs ? files(docs) : `${all.length} access ${all.length === 1 ? 'rule' : 'rules'}`, list: [{ label: 'Not copied:', files: shown }] }
}

/** Lists for the card: files that lack the rules the archive has for them. */
export function leftFiles({ unprotected, bare, readers, missing = [] }: Left & { missing?: string[] }): { label: string; files: string[] }[] {
  return [
    { label: 'Left out by Pod Archive (damaged, or their access rules cannot be read):', files: missing },
    { label: anyone(readers) ? `Readable by ${whoText(readers)}, without the access rules they should have:` : 'Readable only by you, because they did not get their access rules from the archive:', files: unprotected },
    { label: 'Were already here, without the access rules the archive has for them:', files: bare },
  ].filter((l) => l.files.length).map((l) => ({ ...l, files: plainPaths(l.files) }))
}

const href = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input).href

/** Notices when a proof was asked for and did not come, because offer() then ends without a word. */
function watched(prover: Prover) {
  const w = { error: null as string | null, proven: 0, refused: false }
  return Object.assign(w, {
    prover: {
      nonce: async () => {
        try { return await prover.nonce() } catch (e) { w.error = (e as Error).message; throw e }
      },
      prove: async (fields: string[], proof: string) => {
        const ok = await prover.prove(fields, proof)
        if (ok) w.proven++
        else w.refused = true
        return ok
      },
    } satisfies Prover,
  })
}

const NOT_PROVEN = 'The program on this Mac that answers for Pod Archive could not prove that it is Pod Archive.'

/** Does anything listen there? The answer itself does not matter. */
const answers = (archive: string) => fetch(`${archive}/`, { mode: 'no-cors', cache: 'no-store' }).then(() => true, () => false)

/**
 * Offer `url` to the archive. `dropped` resolves when the drag ended on another app and rejects
 * when it was cancelled or ended here; then nothing is read, whatever the archive answers.
 *
 * With `prover` the archive must prove itself before it learns the address, and again for the drop.
 * Without one anything on this Mac could be listening, so `ask` decides: until it resolves the pod
 * is only read to count the files, and nothing is sent. Afterwards only what was counted is sent.
 */
export async function sendToArchive(
  url: string,
  session: Fetch,
  dropped: Promise<void>,
  options: { signal: AbortSignal; prover?: Prover; ask: (files: number) => Promise<void>; onStart?: () => void; onStatus?: (s: HandoffStatus) => void; archive?: string; patience?: number },
): Promise<void> {
  const archive = options.archive ?? ARCHIVE
  const { signal, prover, onStatus } = options
  const read = readOnly(url, session, signal)
  const watch = prover && watched(prover)
  let agreed: Set<string> | null = null
  let taken = false

  const count = async () => {
    const all = new Set<string>([href(url)])
    let n = 0
    const add = (item: { url: string; container: boolean; acl?: string }) => {
      all.add(href(item.url))
      if (item.acl) all.add(href(item.acl))
      if (!item.container && !item.url.endsWith('.acl')) n++
    }
    if (url.endsWith('/')) {
      const onError = (at: string, e: Error) => { throw new Error(`Cannot read ${at}: ${e.message}`) }
      for await (const item of crawl(url, { fetch: read, signal, onError })) add(item)
    } else {
      const link = parseLinks((await read(url, { method: 'HEAD' })).headers.get('link')).find((l) => l.rel.includes('acl'))
      add({ url, container: false, acl: link && new URL(link.href, url).href })
    }
    agreed = all
    return n
  }
  const approve = async () => {
    taken = true
    options.onStart?.()
    if (prover) return true
    try {
      await options.ask(await count())
      return true
    } catch (e) {
      onStatus?.({ state: 'failed', error: (e as Error).message })
      return false
    }
  }
  const fetchPod: Fetch = async (input, init) => {
    if (!prover && !agreed?.has(href(input))) throw new Error('The folder changed after you were asked.')
    return read(input, init)
  }
  // The archive keeps the title as the item's name. Somebody who cannot prove to be the archive gets a neutral one.
  const title = prover ? nameOf(url) : url.endsWith('/') ? 'Solid folder' : 'Solid file'
  await offer(url, title, fetchPod, dropped, { archive, prover: watch?.prover, approve, signal, patience: options.patience, onStatus })

  // After a proven hello, an answer without proof means that the offer has ended: not taken, no alarm.
  if (!watch || taken || (watch.proven && !watch.refused && !watch.error) || !(await dropped.then(() => true, () => false))) return
  if (await answers(archive)) onStatus?.({ state: 'failed', error: watch.error ?? NOT_PROVEN })
}

export class NeedsLogin extends Error {
  constructor() { super('Log in to this pod first. Nothing was copied.') }
}

/** The copy stopped after it had begun. */
export class Interrupted extends Error implements Left {
  readonly bare: string[] = []
  constructor(cause: Error, readonly unprotected: string[], readonly readers: Readers) {
    super(cause.name === 'AbortError' ? 'Cancelled.' : cause.message, { cause })
  }
}

/** Read the list of a share: where everything would go, and which access rules come along. */
async function planOf(address: string, folder: string, owner: string, signal: AbortSignal) {
  // Nothing secret goes along, and receive() checks everything again against the proven list.
  const plain: Fetch = (i, n) => fetch(i, { ...n, signal, redirect: 'error' })
  const single = !address.endsWith('/')
  const from = address.slice(0, address.lastIndexOf('/') + 1)
  let to = folder
  if (!single) {
    // The same name that receive() uses.
    const title = /\/out\/[^/]+\/$/.test(address) ? (await plain(address, { method: 'HEAD' })).headers.get('x-archive-name') : null
    to = `${folder}${title ? encodeURIComponent(decodeURIComponent(title)) : address.slice(0, -1).split('/').pop()!}/`
  }
  const at = (url: string) => new URL(to + url.slice(from.length)).href
  const plan: Plan = { items: new Set(), rules: new Map(), opens: (text, acl) => anyone(readersIn(text, acl, owner)),
    empty: async (r, at) => r.ok && !containedResources(await r.text(), at, r.headers.get('content-type')?.split(';')[0] ?? 'text/turtle').length,
  }
  const folders: string[] = []
  const list: string[] = []
  const rules: string[] = []
  if (single) {
    list.push(address)
    const link = parseLinks((await plain(address, { method: 'HEAD' })).headers.get('link')).find((l) => l.rel.includes('acl'))
    if (link) rules.push(new URL(link.href, address).href)
  } else {
    // What cannot be read here fails again in receive(), which reports it.
    for await (const item of crawl(address, { fetch: plain, signal, onError: () => {} })) {
      if (item.container) folders.push(item.url)
      else if (item.url.endsWith('.acl')) rules.push(item.url)
      else list.push(item.url)
      if (item.acl) rules.push(item.acl)
    }
  }
  for (const url of [...folders, ...list]) plan.items.add(at(url))
  await pool(new Set(rules.filter((r) => r.startsWith(from))), PARALLEL, async (url) => {
    const r = await plain(url, { headers: { accept: 'text/turtle' } })
    if (r.status !== 404) plan.rules.set(at(url), !r.ok || plan.opens(await r.text(), url))
  })
  return { plan, to, from, single, list: list.map(at), folders: folders.map(at).filter((f) => f !== to) }
}

/** receive()'s words for what the proven list calls missing. */
const DAMAGED = 'it is damaged in the archive'

async function checkIdentity(archive: string, prover: Prover, signal: AbortSignal): Promise<void> {
  const nonce = await prover.nonce()
  const r = await fetch(`${archive}/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonce }), signal })
  const proof = r.ok ? (await r.json()).proof : null
  if (typeof proof !== 'string' || !(await prover.prove(['pod-archive/1', 'hello', new URL(archive).port, nonce], proof))) throw new Error(NOT_PROVEN)
}

/**
 * Copy a share into `folder` of the pod. Existing files stay as they are, with their rules. `ask` is
 * called first when access rules come along, or when others can read what comes without any.
 */
export async function bringBack(
  share: string,
  folder: string,
  session: Fetch,
  owner: string | null,
  options: { signal: AbortSignal; prover?: Prover; ask: (q: Incoming) => Promise<void>; onCheck?: () => void; onProgress?: (done: number, total: number) => void; archive?: string },
): Promise<Report> {
  // receive() protects the profile card only when it knows whose pod this is.
  if (!owner) throw new NeedsLogin()
  const { signal, prover } = options
  const address = checkedShare(share, options.archive)
  if (!address) throw new Error('This is not a valid Pod Archive address.')
  signal.throwIfAborted()
  if (prover) await checkIdentity(options.archive ?? ARCHIVE, prover, signal)
  const { plan, to, from, single, list, folders } = await planOf(address, folder, owner, signal)
  if (new URL(to).href !== to || (!single && (to === folder || !to.startsWith(folder)))) throw new Error('The archive sent a name that is not allowed.')
  const { readers, exists } = await readersOf(to, folders, session, owner, signal)
  const inherits = !plan.rules.has(single ? `${list[0]}.acl` : `${to}.acl`)
  // A folder that is already there keeps its rules, so they apply to what is added.
  const byTarget = inherits || (exists && !single)
  if (plan.rules.size || (byTarget && anyone(readers))) {
    await options.ask({ folder, files: list.length, rules: plan.rules.size, inherits, readers: byTarget ? readers : null, opening: [...plan.rules.values()].filter(Boolean).length })
  }

  const target = addOnly(folder, session, signal, plan)
  const path = (url: string) => { const p = url.slice(to.length); try { return decodeURI(p) } catch { return p } }
  /** Written here, while the rule the archive has for it (its own, or that of a folder above) is not in force. */
  const unprotected = (hasRule: (acl: string) => boolean) => list.filter((f) => {
    if (!target.created.has(f) && !target.unsure.has(f)) return false
    let rule = `${f}.acl`
    for (let up = f; !plan.rules.has(rule);) {
      if (up === to || up === folder) return false
      up = new URL(up.endsWith('/') ? '..' : '.', up).href
      rule = `${up}.acl`
    }
    return !hasRule(rule)
  }).map(path)
  let report
  try {
    // The archive reads every file before it sends its list; that can take minutes.
    if (prover) options.onCheck?.()
    report = await receive(address, folder, target.fetch, { owner, prover, signal, onProgress: options.onProgress })
  } catch (e) {
    if (e instanceof DamagedShare || !(target.created.size || target.unsure.size)) throw e
    // Rules that were there before may be others than the archive's.
    throw new Interrupted(e as Error, unprotected((r) => target.created.has(r) || (target.present.has(r) && !anyone(readers))), readers)
  }
  const missing = report.items.filter((i) => i.status === 'failed' && i.error === DAMAGED).map((i) => i.path)
  const rules = report.items.filter((i) => i.path.endsWith('.acl'))
  const keptRules = rules.filter((i) => i.status === 'skipped-exists').map((i) => to + i.path)
  const good = new Set(rules.filter((i) => !['failed', 'skipped-exists'].includes(i.status)).map((i) => to + i.path))
  const bare: string[] = []
  for (const acl of keptRules) {
    const there = await target.fetch(acl, { method: 'HEAD' }).catch(() => null)
    if (!there?.ok) bare.push(path(acl.slice(0, -4)) || './')
  }
  // Of these only what was dropped and written now: files that were here before keep their rules.
  const base = address.split('/').slice(0, 5).join('/') + '/'
  const rulesUnknown = (report.rulesUnknown ?? []).filter((p) => {
    const url = base + p
    if (single ? url !== address : !url.startsWith(address)) return false
    const here = new URL(to + url.slice(from.length)).href
    return [...target.created].some((c) => c === here || (here.endsWith('/') && c.startsWith(here)))
  }).map((p) => (base + p).slice(from.length) || './')
  // Files only, as in the question: access rules are not counted.
  const count = (...how: string[]) => report.items.filter((i) => !i.path.endsWith('.acl') && how.includes(i.status)).length
  const copied = count('copied', 'rewritten')
  const skipped = count('skipped-exists', 'unchanged', 'resumed')
  return { ...report, rulesUnknown, copied, skipped, failed: report.failed - missing.length, missing, keptRules, unprotected: unprotected((r) => good.has(r)), bare, readers, inherits }
}
