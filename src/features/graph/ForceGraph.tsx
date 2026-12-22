/** Force-directed drawing of an RDF graph: drag nodes, scroll to zoom, drag the background to move. */
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'
import { ExternalLink, Maximize, X, ZoomIn, ZoomOut } from 'lucide-preact'
import { Button, IconButton, cn } from '../../ui/kit'
import { go } from '../shared'
import { clip, type GNode, type Graph } from './model'

interface N extends SimulationNodeDatum { n: GNode; r: number }
interface L extends SimulationLinkDatum<N> { label: string; curve: number }

export function ForceGraph({ graph }: { graph: Graph }) {
  const box = useRef<HTMLDivElement>(null)
  const old = useRef(new Map<string, { x: number; y: number }>())
  const [, redraw] = useReducer((x: number) => x + 1, 0)
  const [sel, setSel] = useState<string | null>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [size, setSize] = useState({ w: 800, h: 600 })
  const drag = useRef<{ node: N | null; x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)

  const { sim, nodes, links } = useMemo(() => {
    const nodes: N[] = graph.nodes.map((n, i) => ({ n, r: 7 + Math.min(11, Math.sqrt(n.degree) * 2.5), ...(old.current.get(n.id) ?? { x: 30 * Math.sqrt(i + 1) * Math.cos(i * 2.4), y: 30 * Math.sqrt(i + 1) * Math.sin(i * 2.4) }) }))
    const byId = new Map(nodes.map((n) => [n.n.id, n]))
    const pairs = new Map<string, number>()
    const links: L[] = graph.links.map((l) => {
      const k = [l.source, l.target].sort().join(' ')
      const c = pairs.get(k) ?? 0
      pairs.set(k, c + 1)
      return { source: byId.get(l.source)!, target: byId.get(l.target)!, label: l.label, curve: c }
    })
    const sim = forceSimulation(nodes)
      .force('link', forceLink<N, L>(links).distance(170).strength(0.5))
      .force('charge', forceManyBody().strength(-700).distanceMax(700))
      .force('collide', forceCollide<N>((d) => d.r + 26))
      .force('x', forceX(0).strength(0.05)).force('y', forceY(0).strength(0.06))
      .stop()
    return { sim, nodes, links }
  }, [graph])

  const fit = () => {
    if (!nodes.length) return
    const xs = nodes.map((n) => n.x!), ys = nodes.map((n) => n.y!)
    const [x0, x1, y0, y1] = [Math.min(...xs) - 90, Math.max(...xs) + 90, Math.min(...ys) - 40, Math.max(...ys) + 50]
    const k = Math.min(1.4, size.w / (x1 - x0), size.h / (y1 - y0))
    setView({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, k })
  }
  useEffect(() => {
    const known = nodes.some((n) => old.current.has(n.n.id))
    // Settle first, so the picture does not jump around; then only react to dragging.
    sim.alpha(known ? 0.4 : 1).tick(nodes.length > 150 ? 160 : 260)
    sim.on('tick', () => redraw(0))
    nodes.forEach((n) => old.current.set(n.n.id, { x: n.x!, y: n.y! }))
    if (!known) fit()
    redraw(0)
    return () => { nodes.forEach((n) => old.current.set(n.n.id, { x: n.x!, y: n.y! })); sim.on('tick', null).stop() }
  }, [sim])
  useEffect(() => {
    const ro = new ResizeObserver(() => { const b = box.current; if (b) setSize({ w: b.clientWidth || 800, h: b.clientHeight || 600 }) })
    ro.observe(box.current!)
    return () => ro.disconnect()
  }, [])
  useEffect(() => { fit() }, [size.w, size.h])

  const zoom = (f: number) => setView((v) => ({ ...v, k: Math.min(5, Math.max(0.1, v.k * f)) }))
  const down = (node: N | null) => (e: PointerEvent) => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    drag.current = { node, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }
  }
  const move = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = (e.clientX - d.x) / view.k, dy = (e.clientY - d.y) / view.k
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return
    if (d.node) {
      if (!d.moved) sim.alphaTarget(0.25).restart()
      const b = box.current!.getBoundingClientRect()
      d.node.fx = view.x + (e.clientX - b.left - size.w / 2) / view.k
      d.node.fy = view.y + (e.clientY - b.top - size.h / 2) / view.k
    } else setView((v) => ({ ...v, x: d.vx - dx, y: d.vy - dy }))
    d.moved = true
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.node && !d.moved) setSel(d.node.n.id)
    if (!d.node && !d.moved) setSel(null)
    if (d.node) { d.node.fx = d.node.fy = null; sim.alphaTarget(0) }
  }
  const selected = graph.nodes.find((n) => n.id === sel) ?? null
  const showLabels = links.length <= 120 || view.k > 0.9
  const near = new Set(sel ? links.flatMap((l) => ((l.source as N).n.id === sel || (l.target as N).n.id === sel ? [(l.source as N).n.id, (l.target as N).n.id] : [])) : [])
  return (
    <div ref={box} class="dk-graph relative h-full w-full overflow-hidden">
      <svg width={size.w} height={size.h} viewBox={`${-size.w / 2} ${-size.h / 2} ${size.w} ${size.h}`} class="block touch-none select-none" role="img" aria-label={`Graph with ${graph.nodes.length} resources and ${graph.links.length} links`}
        onPointerDown={down(null)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={(e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0025)) }}>
        <defs><marker id="dk-arrow" viewBox="0 -4 8 8" refX="8" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,-4L8,0L0,4" fill="var(--dk-muted)" /></marker></defs>
        <g transform={`scale(${view.k}) translate(${-view.x} ${-view.y})`}>
          {links.map((l, i) => {
            const s = l.source as N, t = l.target as N
            const dx = t.x! - s.x!, dy = t.y! - s.y!, len = Math.hypot(dx, dy) || 1
            const c = l.curve * 22 * (l.curve % 2 ? 1 : -1)
            const mx = (s.x! + t.x!) / 2 - (dy / len) * c, my = (s.y! + t.y!) / 2 + (dx / len) * c
            const ex = t.x! - mx, ey = t.y! - my, el = Math.hypot(ex, ey) || 1
            const dim = sel && s.n.id !== sel && t.n.id !== sel
            return (
              <g key={i} opacity={dim ? 0.2 : 1}>
                <path d={s === t ? `M${s.x!},${s.y! - s.r} c-30,-40 30,-40 0,0` : `M${s.x},${s.y} Q${mx},${my} ${t.x! - (ex / el) * (t.r + 2)},${t.y! - (ey / el) * (t.r + 2)}`} fill="none" stroke="var(--dk-muted)" stroke-opacity="0.55" stroke-width="1.2" marker-end="url(#dk-arrow)" />
                {showLabels && <text x={(mx + (s.x! + t.x!) / 2) / 2} y={(my + (s.y! + t.y!) / 2) / 2 - 3} text-anchor="middle" font-size="9.5" fill="var(--dk-muted)" stroke="var(--dk-bg)" stroke-width="3" paint-order="stroke">{clip(l.label, 28)}</text>}
              </g>
            )
          })}
          {nodes.map((d) => (
            <g key={d.n.id} data-node={d.n.id} data-uri={d.n.link ?? undefined} transform={`translate(${d.x} ${d.y})`} opacity={sel && sel !== d.n.id && !near.has(d.n.id) ? 0.3 : 1} class="cursor-pointer" tabIndex={0} role="button" aria-label={d.n.title ?? d.n.label}
              onPointerDown={down(d)} onDblClick={(e) => d.n.link && go(d.n.link)(e as unknown as MouseEvent)} onKeyDown={(e) => { if (e.key === 'Enter') setSel(d.n.id) }}>
              <circle r={d.r} fill={d.n.blank ? 'var(--dk-chrome)' : d.n.props.length || d.n.degree > 1 ? 'var(--dk-accent)' : 'var(--dk-accent-soft)'} stroke={sel === d.n.id ? 'var(--dk-fg)' : 'var(--dk-accent)'} stroke-width={sel === d.n.id ? 2.5 : 1.2} />
              <text y={d.r + 12} text-anchor="middle" font-size="11" font-weight={d.n.title ? 600 : 400} fill="var(--dk-fg)" stroke="var(--dk-bg)" stroke-width="3" paint-order="stroke">{clip(d.n.title ?? d.n.label, 30)}</text>
              {d.n.type && <text y={d.r + 23} text-anchor="middle" font-size="9" fill="var(--dk-muted)" stroke="var(--dk-bg)" stroke-width="3" paint-order="stroke">{clip(d.n.type, 30)}</text>}
            </g>
          ))}
        </g>
      </svg>
      <div class="absolute bottom-3 left-3 flex rounded-lg border border-border bg-bg p-0.5 shadow-pop">
        <IconButton size="icon-sm" label="Zoom in" onClick={() => zoom(1.25)}><ZoomIn size={15} /></IconButton>
        <IconButton size="icon-sm" label="Zoom out" onClick={() => zoom(0.8)}><ZoomOut size={15} /></IconButton>
        <IconButton size="icon-sm" label="Fit the graph" onClick={fit}><Maximize size={14} /></IconButton>
      </div>
      {selected && (
        <aside class={cn('absolute top-3 right-3 max-h-[calc(100%-24px)] w-72 overflow-auto rounded-xl border border-border bg-bg p-3 text-base shadow-pop select-text')} aria-label="Selected resource">
          <header class="flex items-start gap-1"><b class="flex-1 font-semibold [overflow-wrap:anywhere]">{selected.title ?? selected.label}</b><IconButton size="icon-sm" label="Close" onClick={() => setSel(null)}><X size={14} /></IconButton></header>
          <p class="mb-2 text-xs [overflow-wrap:anywhere] text-muted">{selected.link ?? (selected.blank ? 'Blank node' : selected.id)}</p>
          {selected.props.length > 0 && <dl class="flex flex-col gap-1.5">{selected.props.slice(0, 40).map((p, i) => <div key={i}><dt class="text-xs text-muted">{p.label}</dt><dd class="[overflow-wrap:anywhere]">{clip(p.value, 400)}</dd></div>)}</dl>}
          {selected.link && <Button class="mt-3" size="sm" onClick={go(selected.link)}><ExternalLink size={13} />Open in databrowser</Button>}
        </aside>
      )}
    </div>
  )
}
