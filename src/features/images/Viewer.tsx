import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-preact'
import { Button, IconButton, Spinner } from '../../ui/kit'
import { PRIVATE_IMG } from '../media/net'
import { OutLink } from '../media/ui'
import { imageAt, type CommonsImage } from './commons'

const ZOOMS = [1, 1.5, 2, 3, 4, 6]

/** One picture, large. ← → change it, + − 0 zoom, Esc closes. */
export function Viewer({ images, index, onIndex, onClose }: { images: CommonsImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const img = images[index]
  const root = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [zoom, setZoom] = useState(1)
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading')

  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    // The grid behind the picture is out of reach meanwhile; tabs and address bar stay usable.
    const behind: HTMLElement[] = []
    for (let e: HTMLElement = root.current!; e.parentElement && !e.classList.contains('dk-tab-view'); e = e.parentElement) {
      for (const o of e.parentElement.children) if (o !== e && o instanceof HTMLElement && !o.inert && !e.parentElement.classList.contains('dk-tab-view')) behind.push(o)
    }
    behind.forEach((e) => { e.inert = true })
    root.current!.focus()
    const measure = () => setBox({ w: area.current!.clientWidth, h: area.current!.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(root.current!)
    return () => { ro.disconnect(); behind.forEach((e) => { e.inert = false }); before?.focus?.() }
  }, [])
  useEffect(() => setZoom(1), [index])
  // The button just used may be gone or disabled now (last picture, largest size): keep the keys working.
  useEffect(() => {
    const f = document.activeElement
    if (!f || f === document.body || (root.current!.contains(f) && (f as HTMLButtonElement).disabled)) root.current!.focus()
  }, [index, zoom])

  const w = img.width || img.thumbWidth
  const h = img.height || img.thumbHeight
  const fit = Math.min(1, Math.max(0, box.w - 32) / w, Math.max(0, box.h - 32) / h) || 0
  const shown = { w: Math.round(w * fit * zoom), h: Math.round(h * fit * zoom) }
  const src = shown.w ? imageAt(img, shown.w * (window.devicePixelRatio || 1)) : ''
  useEffect(() => setState('loading'), [src])

  const move = (d: number) => { const n = index + d; if (n >= 0 && n < images.length) onIndex(n) }
  const step = (d: number) => {
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + d))]
    const a = area.current!
    // Keep the middle of the picture in the middle.
    const cx = (a.scrollLeft + a.clientWidth / 2) / a.scrollWidth, cy = (a.scrollTop + a.clientHeight / 2) / a.scrollHeight
    setZoom(next)
    requestAnimationFrame(() => a.scrollTo(cx * a.scrollWidth - a.clientWidth / 2, cy * a.scrollHeight - a.clientHeight / 2))
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const run = { ArrowRight: () => move(1), ArrowLeft: () => move(-1), Escape: onClose, '+': () => step(1), '=': () => step(1), '-': () => step(-1), '0': () => setZoom(1) }[e.key]
    if (!run) return
    e.preventDefault()
    e.stopPropagation()
    run()
  }
  return (
    <div ref={root} role="dialog" aria-label={img.title} tabIndex={-1} onKeyDown={onKey} class="dk-viewer absolute inset-0 z-30 flex flex-col bg-bg outline-none">
      <div class="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3">
        <b class="min-w-0 truncate font-medium" title={img.title}>{img.title}</b>
        <span class="mx-2 text-sm whitespace-nowrap text-muted tabular-nums">{index + 1} of {images.length}</span>
        <span class="flex-1" />
        <IconButton label="Zoom out" disabled={zoom === ZOOMS[0]} onClick={() => step(-1)}><ZoomOut size={16} /></IconButton>
        <span class="dk-zoom w-12 text-center text-sm text-muted tabular-nums" title="Size compared with the original">{Math.round(fit * zoom * 100)} %</span>
        <IconButton label="Zoom in" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => step(1)}><ZoomIn size={16} /></IconButton>
        <IconButton label="Fit to the window" disabled={zoom === 1} onClick={() => setZoom(1)}><Maximize2 size={15} /></IconButton>
        <IconButton label="Close the picture" onClick={onClose}><X size={17} /></IconButton>
      </div>
      <div class="relative min-h-0 flex-1 bg-chrome">
        <div ref={area} class="dk-picture absolute inset-0 grid [place-content:safe_center] overflow-auto p-4">
          {src && (
            <div class="relative bg-chrome-2" style={{ width: shown.w, height: shown.h }}>
              {/* The small picture from the grid until the large one is there. */}
              {state !== 'ok' && <img src={img.thumb} alt="" {...PRIVATE_IMG} draggable={false} class="absolute inset-0 size-full" />}
              <img key={src} src={src} alt={img.description || img.title} width={shown.w} height={shown.h} {...PRIVATE_IMG} draggable={false} class="absolute inset-0 size-full max-w-none" onLoad={() => setState('ok')} onError={() => setState('error')} onDblClick={() => (zoom === 1 ? step(2) : setZoom(1))} />
            </div>
          )}
        </div>
        {state === 'loading' && <span aria-live="polite" data-busy class="pointer-events-none absolute top-3 right-4 flex items-center gap-2 rounded-full bg-bg px-3 py-1 text-sm text-muted shadow-pop"><Spinner size={12} />Loading</span>}
        {state === 'error' && <span aria-live="assertive" class="absolute top-3 right-4 rounded-full bg-bg px-3 py-1 text-sm text-bad shadow-pop">The large picture could not be loaded.</span>}
        {index > 0 && <Button aria-label="Previous picture" class="absolute top-1/2 left-3 size-9 -translate-y-1/2 justify-center rounded-full p-0" onClick={() => move(-1)}><ChevronLeft size={19} /></Button>}
        {index < images.length - 1 && <Button aria-label="Next picture" class="absolute top-1/2 right-3 size-9 -translate-y-1/2 justify-center rounded-full p-0" onClick={() => move(1)}><ChevronRight size={19} /></Button>}
      </div>
      <footer class="flex shrink-0 items-center gap-4 border-t border-border px-4 py-2.5 text-sm select-text">
        <div class="min-w-0 flex-1">
          <p class="truncate"><span class="text-muted">Author:</span> <span class="dk-artist">{img.artist}</span></p>
          {img.description && <p class="truncate text-muted" title={img.description}>{img.description}</p>}
        </div>
        <span class="dk-license whitespace-nowrap">{img.licenseUrl ? <OutLink href={img.licenseUrl}>{img.license}</OutLink> : img.license}</span>
        <OutLink href={img.page}>Wikimedia Commons</OutLink>
      </footer>
    </div>
  )
}
