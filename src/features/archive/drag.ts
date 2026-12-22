/** Which drags and drops concern Pod Archive. No app state in here, so it can be tested. */
import { uploadSpot } from './spots'
import { checkedShare, claimsShare, ARCHIVE } from './guard'

export interface DragHost {
  /** Is this address known to be on a Solid server? */
  isSolid: (url: string) => boolean
  /** The folder shown in the tab that `path` is in, if it shows one. */
  openFolder: (path: EventTarget[]) => string | null
  /** May the archive be told about it? Only pods with a login here, and the embedded pod. */
  mayOffer: (url: string) => boolean
  send: (url: string, dropped: Promise<void>) => void
  bringBack: (share: string, folder: string) => void
  /** Files from Finder or another app. Nothing has seen the drop yet. */
  filesDropped: (files: File[], folder: string) => void
  /** Files for an element of SolidOS that takes them itself, like the photo of a contact. */
  filesOnSpot: (files: File[], spot: Element, e: DragEvent) => void
  refuse: (reason: string) => void
  highlight: (element: Element | null) => void
}

const isElement = (t: unknown): t is Element => !!t && (t as Node).nodeType === 1

/** The address a drag carries: what mashlib put on it, or the link itself. */
export function draggedUrl(e: Pick<DragEvent, 'dataTransfer' | 'composedPath'>): string | undefined {
  const set = e.dataTransfer?.getData('text/uri-list').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
  if (set) return set
  const source = e.composedPath()[0]
  // Selected text also starts a drag; its source is a text node.
  if (!isElement(source)) return undefined
  const link = source.closest('a[href]') as HTMLAnchorElement | null
  return link?.href || aboutOf(source)
}

/** SolidOS marks rows with about="<address>". */
function aboutOf(el: Element): string | undefined {
  return el.getAttribute('about')?.match(/^<([^<>]+)>$/)?.[1]
}

function withoutFragment(address: string): string | undefined {
  try {
    const u = new URL(address)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return undefined
    u.hash = ''
    return u.href.replace(/#$/, '')
  } catch {
    return undefined
  }
}

/**
 * The folder whose content is shown where `path` leads. Asked from SolidOS's folder view itself: the
 * address of the tab changes as soon as somebody goes on, while the old folder stays until the next has loaded.
 */
export function shownFolder(path: EventTarget[]): string | null {
  const els = path.filter(isElement)
  const list = els.find((t) => t.localName === 'folder-pane-container') as (Element & { subject?: { uri?: string } }) | undefined
  let uri = list?.subject?.uri
  if (!list) {
    if (els.some((t) => t.localName === 'folder-pane-sidebar')) return null
    const view = els.find((t) => t.classList.contains('dk-outline'))?.querySelector('folder-pane-view') as (Element & { getActiveContainer?: () => { uri?: string } | undefined }) | null | undefined
    uri = view?.getActiveContainer?.()?.uri
  }
  return uri?.endsWith('/') ? uri : null
}

export function createDragHandlers(host: DragHost, archive: () => string = () => ARCHIVE) {
  /** The drag that started in this window, if one is running. */
  let own: { here: boolean } | null = null

  /** The folder a drop would go into, and the element that stands for it. */
  const target = (path: EventTarget[]): { folder: string; element: Element } | null => {
    const row = path.find((t): t is Element => isElement(t) && !!aboutOf(t))
    const uri = row && withoutFragment(aboutOf(row)!)
    if (row && uri?.endsWith('/') && usable(uri)) return { folder: uri, element: row }
    const open = host.openFolder(path)
    const page = path.find((t): t is Element => isElement(t) && t.classList.contains('dk-outline'))
    return open && page && usable(open) ? { folder: open, element: page } : null
  }
  const usable = (url: string) => !url.startsWith(`${archive()}/`) && host.isSolid(url)

  const fromFinder = (e: DragEvent) => !own && [...(e.dataTransfer?.types ?? [])].includes('Files')
  /** A form field for files may take them itself. */
  const picker = (path: EventTarget[]) => path.some((t) => isElement(t) && t.matches('input[type=file]'))
  const inFolderPane = (path: EventTarget[]) => path.some((t) => isElement(t) && t.localName === 'folder-pane-container')

  const editable = (path: EventTarget[]) =>
    path.some((t) => isElement(t) && (/^(INPUT|TEXTAREA)$/.test(t.tagName) || (t as HTMLElement).isContentEditable))

  return {
    /** Bubble phase: after mashlib put its data on the event. */
    dragstart(e: DragEvent) {
      const drag = { here: false }
      own = drag
      const source = e.composedPath()[0]
      let settle!: (ok: boolean) => void
      const dropped = new Promise<void>((resolve, reject) => { settle = (ok) => (ok ? resolve() : reject(new Error('not dropped on another app'))) })
      dropped.catch(() => {})
      const ended = (end: Event) => {
        if (own === drag) own = null
        settle(end.isTrusted && !drag.here && (end as DragEvent).dataTransfer?.dropEffect !== 'none')
      }
      // On the source itself: a list that is redrawn during the drag removes it from the page.
      source?.addEventListener('dragend', ended, { once: true })

      // Only a person can drag. Scripts can send the event, but not a trusted one.
      if (!e.isTrusted || e.defaultPrevented || !e.dataTransfer) return
      const address = draggedUrl(e)
      const url = address && withoutFragment(address)
      if (!url || !usable(url) || !host.mayOffer(url)) return
      if (!e.dataTransfer.getData('text/uri-list')) {
        e.dataTransfer.setData('text/uri-list', address)
        e.dataTransfer.setData('text/plain', address)
      }
      host.send(url, dropped)
    },

    /**
     * Capture phase, dragenter and dragover: files go into a folder or nowhere. SolidOS must not see
     * them, or it shows that it takes them. Both need an effect: without one WebKit offers a copy.
     */
    overFirst(e: DragEvent) {
      host.highlight(null)
      if (!fromFinder(e) || picker(e.composedPath())) return
      const element = uploadSpot(e.composedPath()) ?? target(e.composedPath())?.element ?? null
      e.preventDefault() // otherwise the window would open the file
      e.stopImmediatePropagation()
      e.dataTransfer!.dropEffect = element ? 'copy' : 'none'
      host.highlight(element)
    },

    /** Bubble phase: only what mashlib and other features left alone. */
    dragover(e: DragEvent) {
      if (fromFinder(e)) return // answered in overFirst
      const path = e.composedPath()
      if (e.defaultPrevented || editable(path)) return host.highlight(null)
      const types = [...(e.dataTransfer?.types ?? [])]
      // What is on the drag can only be read on drop, so any address from outside is let in here.
      const to = !own && (types.includes('text/uri-list') || types.includes('text/plain')) && !types.includes('Files') ? target(path) : null
      e.preventDefault() // otherwise the window would open whatever is dropped on it
      e.dataTransfer!.dropEffect = to ? 'copy' : 'none'
      host.highlight(to?.element ?? null)
    },

    /** Capture phase: an archive share is taken before mashlib's drop targets see it. */
    dropFirst(e: DragEvent) {
      if (own) own.here = true
      host.highlight(null)
      const data = e.dataTransfer
      if (e.isTrusted && data && !picker(e.composedPath()) && (fromFinder(e) || (data.files?.length && inFolderPane(e.composedPath())))) {
        // SolidOS uploads dropped files at once, into the folder it shows by then. Here the question
        // comes first, and the folder is the one that took the drop.
        e.preventDefault()
        e.stopImmediatePropagation()
        const spot = uploadSpot(e.composedPath())
        const to = target(e.composedPath())
        if (!spot && !to) return host.refuse('Drop files on a folder of your pod.')
        if ([...data.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory)) return host.refuse('Folders cannot be dropped here. Select the files instead.')
        if (!data.files.length) return
        if (spot) host.filesOnSpot([...data.files], spot, e)
        else host.filesDropped([...data.files], to!.folder)
        return
      }
      const claimed = data && claimsShare(data.getData('text/uri-list') || data.getData('text/plain'), archive())
      if (!claimed || !e.isTrusted) return
      const path = e.composedPath()
      if (editable(path)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const share = checkedShare(claimed, archive())
      if (!share) return host.refuse('This is not a valid Pod Archive address. Nothing was copied.')
      const to = target(path)
      if (!to) return host.refuse('Open a folder of your pod and drop it there.')
      host.bringBack(share, to.folder)
    },

    /** Bubble phase: nobody wanted it. */
    dropLast(e: DragEvent) {
      if (!e.defaultPrevented && !editable(e.composedPath())) e.preventDefault()
    },

    left() {
      host.highlight(null)
    },
  }
}
