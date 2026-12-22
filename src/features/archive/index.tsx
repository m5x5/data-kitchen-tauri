/**
 * Drag and drop with Pod Archive, the desktop app that keeps pod folders compactly.
 * Contract: Pod Archive's DESIGN.md, "Dragging".
 */
import { render } from 'preact'
import { defineFeature } from '../types'
import { mash, routedFetch } from '../../solid'
import { accounts } from '../accounts/accounts'
import { store } from '../../store'
import { tabs } from '../../tabs'
import { parentUri } from '../../core/uri'
import { createDragHandlers, shownFolder } from './drag'
import { addTransfer, TransferList, type Transfer } from './status'
import { ask, files, plainPath, plainPaths, sendQuestion, Declined, type Question } from './consent'
import { uploadDropped, type Uploaded } from './files'
import { handToSolidOS } from './spots'
import { nameOf } from './names'
import { archiveAddress, archiveProver } from './prover'
import { NOWHERE, type Fetch } from './guard'

const transfer = () => import('./transfer')

let archive = NOWHERE

/** The account that answers `url`, kept for the whole copy even if another one becomes active. */
function loginFor(url: string): { owner: string | null; fetch: Fetch } {
  const owner = accounts.accountFor(url)?.webId ?? null
  return { owner, fetch: owner ? accounts.fetchFor(owner) : (input, init) => routedFetch()(input as string, init) }
}

const reason = (e: unknown) => ((e as Error)?.name === 'AbortError' ? 'Cancelled.' : String((e as Error)?.message ?? e))

const LDP = 'http://www.w3.org/ns/ldp#'

/** In the embedded pod, listed by a container, or answered with a Solid server's headers. */
function isSolid(url: string): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.origin === location.origin) return false
  if (store.pod?.baseUrl && u.origin === new URL(store.pod.baseUrl).origin) return true
  const { kb, $rdf } = mash
  const doc = $rdf.sym(url)
  if (kb.holds(undefined, $rdf.sym(LDP + 'contains'), doc)) return true
  if (kb.holds(undefined, $rdf.sym('http://www.w3.org/ns/pim/space#storage'), doc)) return true
  const header = (name: string): string => (kb.fetcher.getHeader(doc, name) ?? []).join(',')
  return /rel="?(acl|type)"?/.test(header('link')) && /ns\/ldp#|\.acl|\.acr/.test(header('link')) || header('wac-allow') !== ''
}

/** Pods with a login here, and the embedded pod. */
function mayOffer(url: string): boolean {
  return !!accounts.accountFor(url) || (!!store.pod?.baseUrl && new URL(url).origin === new URL(store.pod.baseUrl).origin)
}

type Update = ReturnType<typeof addTransfer>
/** Ask in the card. Rejects unless a person says yes. */
async function askIn(update: Update, q: Question, signal: AbortSignal): Promise<void> {
  try {
    await ask(q, (open) => update({ state: 'asking', title: open.title, detail: open.detail, address: open.address, question: { yes: open.yes, answer: open.answer } }), signal)
  } finally {
    update({ state: 'running', question: undefined, detail: undefined })
  }
}

const uploaded = (r: Uploaded, into: string): Partial<Transfer> => ({
  state: r.failed.length ? 'failed' : r.present.length ? 'partial' : 'done',
  title: `${files(r.copied.length)} uploaded into ${into}`,
  detail: r.present.length ? 'Files that are already here were not changed.' : undefined,
  list: [
    { label: 'Not uploaded:', files: r.failed.slice(0, 100).map((f) => `${plainPath(f.name)}: ${f.error}`) },
    { label: 'Already here:', files: plainPaths(r.present.map(encodeURIComponent)) },
  ].filter((l) => l.files.length),
})

/** Files on the photo of a contact and the like: SolidOS writes them, after the question. */
async function uploadToSpot(list: File[], spot: Element, e: DragEvent) {
  const abort = new AbortController()
  const what = list.length === 1 ? plainPath(list[0].name) : files(list.length)
  const update = addTransfer({ direction: 'in', state: 'running', title: `Upload ${what}`, cancel: () => abort.abort() })
  const dataTransfer = new DataTransfer()
  for (const f of list) dataTransfer.items.add(f)
  const at = { clientX: e.clientX, clientY: e.clientY }
  const drop = () => {
    let taken = true
    // Before SolidOS's handler on document, which would ask a second time about a drop nobody took.
    const unused = (d: Event) => { taken = false; d.stopPropagation() }
    document.body.addEventListener('drop', unused)
    try {
      spot.dispatchEvent(new DragEvent('drop', { bubbles: true, composed: true, cancelable: true, dataTransfer, ...at }))
    } finally { document.body.removeEventListener('drop', unused) }
    return taken
  }
  try {
    const r = await handToSolidOS(list, drop, {
      writer: mash.kb.fetcher,
      login: loginFor,
      signal: abort.signal,
      ask: async (q) => {
        await askIn(update, q, abort.signal)
        update({ title: `Uploading ${what}` })
      },
    })
    update(uploaded(r, nameOf(r.folder)))
  } catch (error) {
    update({ state: 'failed', title: `${what} was not uploaded`, detail: reason(error) })
  }
}

/** Upload what was dropped from Finder. `folder` is the one that took the drop, whatever is shown later. */
async function upload(list: File[], folder: string) {
  const { owner, fetch } = loginFor(folder)
  const into = nameOf(folder)
  const abort = new AbortController()
  const update = addTransfer({ direction: 'in', state: 'running', title: `Upload into ${into}`, address: folder, cancel: () => abort.abort() })
  if (!owner) {
    return update({ state: 'failed', title: `${into} was not changed`, detail: 'Log in to this pod first. Nothing was uploaded.', action: { label: 'Log in', run: () => store.setUi({ loginOpen: true }) } })
  }
  try {
    const r = await uploadDropped(list, folder, fetch, owner, {
      signal: abort.signal,
      ask: async (q) => {
        await askIn(update, q, abort.signal)
        update({ title: `Uploading into ${into}` })
      },
      onProgress: (done, total) => update({ done, total, detail: `${done} of ${total}` }),
    })
    update(uploaded(r, into))
    if (!r.copied.length) return
  } catch (e) {
    return update({ state: 'failed', title: `${into} was not changed`, detail: `${reason(e)} Nothing was uploaded.` })
  }
  await reload(folder)
}

function send(url: string, dropped: Promise<void>) {
  const abort = new AbortController()
  let update: Update | null = null
  void Promise.all([transfer(), archiveProver()]).then(async ([{ sendToArchive }, prover]) => {
    const name = nameOf(url)
    const sending = `Sending ${name} to Pod Archive`
    const card = () => (update ??= addTransfer({ direction: 'out', state: 'running', title: prover ? sending : `Counting the files in ${name}`, cancel: () => abort.abort() }))
    let agreed = !!prover
    await sendToArchive(url, loginFor(url).fetch, dropped, {
      archive,
      signal: abort.signal,
      prover,
      onStart: card,
      ask: async (n) => {
        await askIn(card(), sendQuestion(name, n, url.endsWith('/')), abort.signal)
        agreed = true
        card()({ title: sending })
      },
      onStatus: (s) => {
        if (s.state === 'sending') card()({ done: s.done, total: s.total, detail: `${s.done} of ${s.total}` })
        else if (s.state === 'sent') card()({ state: 'done', title: `${name} is in Pod Archive`, detail: files(s.documents), done: undefined, total: undefined })
        else {
          const started = agreed && update
          const why = abort.signal.aborted ? 'Cancelled.' : s.error
          card()({ state: 'failed', title: `${name} was not archived`, detail: started ? why : `${why} Nothing was sent.` })
        }
      },
    })
  }).catch((e) => console.error('Pod Archive offer', e))
}

async function bringBack(share: string, folder: string) {
  const abort = new AbortController()
  const { bringBack, copyQuestion, inheritText, failures, leftFiles, unknownRules, DamagedShare, Interrupted, NeedsLogin } = await transfer()
  const into = nameOf(folder)
  const { owner, fetch } = loginFor(folder)
  const working = `Copying from Pod Archive into ${into}`
  const update = addTransfer({ direction: 'in', state: 'running', title: working, address: folder, detail: 'Checking the files and their access rules', cancel: () => abort.abort() })
  try {
    const r = await bringBack(share, folder, fetch, owner, {
      archive,
      signal: abort.signal,
      prover: await archiveProver(),
      ask: async (q) => {
        await askIn(update, copyQuestion(q), abort.signal)
        update({ title: working })
      },
      onCheck: () => update({ detail: 'Pod Archive is checking the files…' }),
      onProgress: (done, total) => update(total ? { done, total, detail: `${done} of ${total}` } : { detail: 'Reading the list of files' }),
    })
    const detail = [
      r.skipped > 0 && `${files(r.skipped)} already here, not changed.`,
      r.keptRules.length > 0 && `Access rules of existing files kept (${r.keptRules.length}).`,
      r.inherits && r.copied > 0 && inheritText(into),
    ].filter(Boolean).join(' ')
    const { warning, list: unknown } = unknownRules(r, into)
    const failed = failures(r)
    const list = [...failed.list, ...unknown, ...leftFiles(r)]
    if (r.failed) {
      update({ state: 'failed', title: `${failed.count} could not be copied into ${into}`, detail: [`${files(r.copied)} copied.`, detail].filter(Boolean).join(' '), list, warning })
    } else if (r.missing.length) update({ state: 'partial', title: `${files(r.copied)} copied into ${into}, ${r.missing.length} missing`, detail, list, warning })
    else update({ state: 'done', title: `${files(r.copied)} copied into ${into}`, detail, list, warning })
  } catch (e) {
    if (e instanceof NeedsLogin) {
      return update({ state: 'failed', title: `${into} was not changed`, detail: reason(e), action: { label: 'Log in', run: () => store.setUi({ loginOpen: true }) } })
    }
    if (e instanceof DamagedShare) {
      // The names come without a proof: text only.
      return update({
        state: 'failed', title: `${into} was not changed`, list: [{ label: 'According to Pod Archive:', files: plainPaths(e.paths) }],
        detail: 'Pod Archive cannot give out the items below: they are damaged, or their access rules cannot be read. So nothing was copied. In Pod Archive you can share the rest without them.',
      })
    }
    if (!(e instanceof Interrupted)) {
      return update({ state: 'failed', title: `${into} was not changed`, detail: e instanceof Declined ? `${e.message} Nothing was copied.` : reason(e) })
    }
    update({ state: 'failed', title: `Nothing more was copied into ${into}`, detail: e.message, list: leftFiles(e) })
  }
  await reload(folder)
}

/** Read the folder again and redraw the tabs that show it or its parent. */
async function reload(folder: string) {
  const { kb, $rdf } = mash
  const doc = $rdf.sym(folder)
  try {
    kb.fetcher.unload(doc)
    await kb.fetcher.load(doc, { force: true })
  } catch { /* the view below shows the error */ }
  const parent = parentUri(folder)
  for (const tab of tabs.tabs) {
    const uri = tab.history.current
    if (uri && (uri === folder || uri === parent)) await tabs.show(tab, uri, { reload: true })
  }
}

let frame: HTMLElement | null = null
/** A frame around the drop target. An overlay, because rows live in shadow roots. */
function highlight(el: Element | null) {
  if (!el) { frame?.remove(); frame = null; return }
  if (!frame) {
    frame = document.createElement('div')
    frame.className = 'dk-drop-frame pointer-events-none fixed z-50 rounded-lg border-2 border-accent'
    document.getElementById('dk-overlay')!.append(frame)
  }
  const r = el.getBoundingClientRect()
  Object.assign(frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${Math.min(r.height, innerHeight - r.top)}px` })
}

export default defineFeature({
  id: 'archive',
  title: 'Pod Archive',
  builtin: true, // no page and no menu entry: it is only drag and drop
  init: () => {
    const root = document.createElement('div')
    root.className = 'dk-ui'
    document.body.append(root)
    render(<TransferList />, root)

    const on = createDragHandlers({
      isSolid,
      openFolder: shownFolder,
      mayOffer,
      send,
      filesDropped: (list, folder) => void upload(list, folder).catch((e) => store.toast('error', reason(e))),
      filesOnSpot: (list, spot, e) => void uploadToSpot(list, spot, e),
      bringBack: (share, folder) => void bringBack(share, folder).catch((e) => store.toast('error', reason(e))),
      refuse: (text) => store.toast('info', text),
      highlight,
    }, () => archive)
    void archiveAddress().then((a) => { archive = a })
    window.addEventListener('dragstart', on.dragstart)
    window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) on.overFirst(e) }, true)
    window.addEventListener('dragover', on.overFirst, true) // mashlib's own targets stop the event
    // On body, not window: SolidOS's access control widget cancels every dragover on document,
    // which would look as if somebody had taken it.
    document.body.addEventListener('dragover', on.dragover)
    window.addEventListener('drop', on.dropFirst, true)
    window.addEventListener('drop', on.dropLast)
    document.documentElement.addEventListener('dragleave', (e) => { if (!e.relatedTarget) on.left() })
    window.addEventListener('dragend', on.left)
  },
})
