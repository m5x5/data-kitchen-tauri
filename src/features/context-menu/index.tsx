/** The app's own context menu on links, databrowser items and the page. Text fields and selected text keep the normal one. */
import { render } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { MousePointerClick } from 'lucide-preact'
import { backend } from '../../backend'
import { isInternal, parentUri } from '../../core/uri'
import { store } from '../../store'
import { tabs } from '../../tabs'
import { cn } from '../../ui/kit'
import { editResource, editors, openEditorSettings } from '../editors/edits'
import { openFileManager } from '../files/open'
import { openGraph } from '../graph/open'
import { queryUri } from '../query/engine'
import { openCopy, openSync } from '../transfer/open'
import { openWebPage } from '../web/open'
import { feature } from '../registry'
import { defineFeature } from '../types'
import { entries, hit, place, type ActionId, type MenuContext } from './model'

function run(id: ActionId, c: MenuContext) {
  const uri = c.target?.uri ?? c.page
  switch (id) {
    case 'up': return tabs.up()
    case 'back': return tabs.back()
    case 'forward': return tabs.forward()
    case 'reload': return tabs.reload()
    case 'devtools': return void backend.toggleDevtools()
  }
  if (!uri) return
  const doc = uri.replace(/#.*$/, '')
  if (id.startsWith('edit:')) return void editResource(doc, editors()[Number(id.slice(5))])
  switch (id) {
    case 'rebase': return void tabs.go(uri)
    case 'new-tab': return void tabs.open(uri)
    case 'web': return openWebPage(uri)
    case 'browser': return void backend.openExternal(uri).catch((e) => store.toast('error', String(e)))
    case 'copy': return void navigator.clipboard.writeText(uri).then(() => store.toast('info', 'Link copied', 1500), () => store.toast('error', 'The link could not be copied.'))
    case 'save-pod': return openFileManager({ source: doc, action: 'copy' })
    case 'save-mac': return openFileManager({ source: doc, action: 'copy', to: 'mac' })
    case 'transfer': return openCopy(doc)
    case 'sync': return openSync(doc.replace(/\?.*$/, ''))
    case 'query': return void tabs.open(queryUri(doc))
    case 'graph': return openGraph(doc)
    case 'edit-setup': return openEditorSettings()
  }
}

function ContextMenu({ x, y, ctx, onClose }: { x: number; y: number; ctx: MenuContext; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const groups = entries(ctx)
  useLayoutEffect(() => {
    const b = ref.current!.getBoundingClientRect()
    setPos(place(x, y, b.width, b.height, window.innerWidth, window.innerHeight))
    ref.current!.focus()
  }, [])
  useEffect(() => {
    const out = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    document.addEventListener('mousedown', out, true)
    document.addEventListener('wheel', out, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', out, true)
      document.removeEventListener('wheel', out, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [])
  const keys = (e: KeyboardEvent) => {
    const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    const to = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus() }
    if (e.key === 'ArrowDown') to(i + 1)
    else if (e.key === 'ArrowUp') to(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') to(0)
    else if (e.key === 'End') to(-1)
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose() }
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const after = [...items.slice(i + 1), ...items.slice(0, i + 1)]
      after.find((b) => b.textContent!.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus()
    }
  }
  const uri = ctx.target?.uri ?? ctx.page
  return (
    <div ref={ref} role="menu" aria-label="Context menu" tabIndex={-1} onKeyDown={keys} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}
      class="dk-context-menu fixed z-80 max-h-[calc(100vh-12px)] w-72 overflow-auto rounded-lg border border-border bg-bg p-1 text-base shadow-pop outline-none select-none" style={{ left: `${pos.left}px`, top: `${pos.top}px` }}>
      {uri && <div class="truncate px-2 pt-1 pb-1.5 text-left text-xs text-muted" title={uri} dir="rtl"><bdi>{uri.replace(/^https?:\/\//, '')}</bdi></div>}
      {groups.map((g, i) => (
        <div key={i} role="group" class={cn((i > 0 || uri) && 'mt-1 border-t border-border pt-1')}>
          {g.map((e) => (
            <button key={e.id} type="button" role="menuitem" data-action={e.id} disabled={e.disabled} onClick={() => { onClose(); run(e.id, ctx) }} onMouseEnter={(ev) => (ev.currentTarget as HTMLElement).focus()}
              class="flex w-full items-center rounded-md px-2 py-1 text-left outline-none enabled:focus:bg-accent enabled:focus:text-accent-fg disabled:opacity-45">{e.label}</button>
          ))}
        </div>
      ))}
    </div>
  )
}

function install() {
  const host = document.createElement('div')
  document.getElementById('dk-overlay')!.append(host)
  let returnTo: HTMLElement | null = null
  const close = () => {
    render(null, host)
    returnTo?.focus?.({ preventScroll: true })
    returnTo = null
  }
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return
    const path = e.composedPath()
    const h = hit(path, location.origin)
    if (h.menu === 'native') return
    // Selected text: Copy, Look Up, Speak and Share are in the system's menu.
    const sel = getSelection()
    if (!h.target && sel && !sel.isCollapsed && sel.containsNode(e.target as Node, true)) return
    e.preventDefault()
    const tab = tabs.current
    const cur = tab?.history.current ?? null
    const page = cur && !isInternal(cur) ? cur : null
    let { clientX: x, clientY: y } = e
    if (!x && !y) { const b = (e.target as Element).getBoundingClientRect(); x = b.left; y = b.bottom } // opened with the keyboard
    render(null, host)
    returnTo = document.activeElement as HTMLElement | null
    const ctx: MenuContext = {
      target: h.target, page, editors: editors(), transfer: !!feature('transfer'),
      canBack: !!(tab?.nav?.canBack || tab?.history.canBack), canForward: !!(tab?.nav?.canForward || tab?.history.canForward), canUp: !!(page && parentUri(page)),
    }
    render(<ContextMenu x={x} y={y} ctx={ctx} onClose={close} />, host)
  })
}

export default defineFeature({ id: 'context-menu', title: 'Context menu', icon: MousePointerClick, builtin: true, init: install })
