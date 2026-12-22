/**
 * Drag and drop for the Customize page, on pointer events (WebKit's own drag and drop is taken by
 * the window and cannot show where an entry will land). Rows carry data-menu and data-index.
 */
import type { UiModel } from './model'

export type Payload = { from: 'catalog'; iri: string; label: string } | { from: 'menu'; menu: string; key: string; index: number; label: string }
export interface Drop { menu: string; index: number; into: boolean }

/** Where a pointer over a row drops: before it, after it, or (middle of a menu row) into it. */
export function dropAt(row: { menu: string; index: number; submenu: string | null; size: number }, ratio: number): Drop {
  if (row.submenu && ratio > 0.28 && ratio < 0.72) return { menu: row.submenu, index: row.size, into: true }
  return { menu: row.menu, index: ratio < 0.5 ? row.index : row.index + 1, into: false }
}

/** Do the drop. `index` counts the rows as they are on screen, with a moved entry still in place. */
export function applyDrop(m: UiModel, p: Payload, d: Drop): string {
  if (p.from === 'catalog') return m.add(d.menu, p.iri, d.index)
  const index = p.menu === d.menu && d.index > p.index ? d.index - 1 : d.index
  return m.move(p.menu, p.key, d.menu, index)
}

function locate(x: number, y: number): Drop | null {
  const el = document.elementFromPoint(x, y)
  const row = el?.closest<HTMLElement>('[data-row="item"]')
  if (row) {
    const r = row.getBoundingClientRect()
    return dropAt({ menu: row.dataset.menu!, index: Number(row.dataset.index), submenu: row.dataset.submenu ?? null, size: Number(row.dataset.size ?? 0) }, (y - r.top) / r.height)
  }
  const zone = el?.closest<HTMLElement>('[data-zone]')
  return zone ? { menu: zone.dataset.zone!, index: Number(zone.dataset.size ?? 0), into: true } : null
}

/** Start following the pointer; a drag begins after 5 px, so clicks stay clicks. */
export function startDrag(e: PointerEvent, payload: Payload, onOver: (d: Drop | null) => void, onDrop: (d: Drop) => void): void {
  if (e.button !== 0 || (e.target as Element).closest('button,select,input,a')) return
  const x0 = e.clientX
  const y0 = e.clientY
  const scroller = (e.target as Element).closest<HTMLElement>('#MainContent')
  let ghost: HTMLElement | null = null
  let drop: Drop | null = null
  let speed = 0
  let timer = 0
  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
      ghost = document.createElement('div')
      ghost.className = 'pointer-events-none fixed top-0 left-0 z-100 rounded-lg border border-accent bg-bg px-2.5 py-1.5 text-base text-fg shadow-pop dk-ui'
      ghost.textContent = payload.label
      document.body.append(ghost)
      document.body.style.cursor = 'grabbing'
      timer = window.setInterval(() => { if (speed) scroller?.scrollBy(0, speed) }, 16)
    }
    ev.preventDefault()
    ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 8}px)`
    const box = scroller?.getBoundingClientRect()
    speed = box ? (ev.clientY < box.top + 40 ? -8 : ev.clientY > box.bottom - 40 ? 8 : 0) : 0
    drop = locate(ev.clientX, ev.clientY)
    onOver(drop)
  }
  const end = (ev?: Event) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', key, true)
    window.clearInterval(timer)
    document.body.style.cursor = ''
    ghost?.remove()
    onOver(null)
    if (ev?.type === 'pointerup' && ghost && drop) onDrop(drop)
  }
  const cancel = () => end()
  const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end() } }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', key, true)
}
