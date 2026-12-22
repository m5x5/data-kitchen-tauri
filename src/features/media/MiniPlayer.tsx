/** The player bar at the bottom of the window: shown while something is in the queue. */
import { useEffect, useRef, useState } from 'preact/hooks'
import { Clapperboard, Dices, ListMusic, Maximize, Music2, Pause, Play, SkipBack, SkipForward, Trash2, Volume2, VolumeX, X } from 'lucide-preact'
import { Button, IconButton, Spinner, cn } from '../../ui/kit'
import { Cover } from './ui'
import { formatTime } from './types'
import { usePlayer } from './usePlayer'

const range = 'h-4 min-w-0 cursor-default accent-accent rounded focus-visible:outline-2 focus-visible:outline-ring'

function QueuePanel({ onClose }: { onClose: () => void }) {
  const p = usePlayer(true)
  const list = p.queue.upcoming
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <section aria-label="Queue" class="absolute right-3 bottom-full z-50 mb-2 flex max-h-[60vh] w-95 flex-col rounded-xl border border-border bg-bg shadow-pop">
      <header class="flex items-center gap-1.5 border-b border-border py-2 pr-2 pl-4">
        <h3 class="flex-1 text-[14px] font-semibold">Queue <span class="font-normal text-muted">{list.length}</span></h3>
        <Button size="sm" class={cn('dk-shuffle', p.queue.shuffled && 'border-accent! bg-accent-soft! text-accent!')} aria-pressed={p.queue.shuffled} title="Play in random order" onClick={() => p.setShuffle(!p.queue.shuffled)}><Dices size={13} />Shuffle</Button>
        <Button size="sm" class="dk-clear" title="Stop and empty the queue" onClick={() => { p.clear(); onClose() }}><Trash2 size={13} />Clear</Button>
        <IconButton label="Close the queue" size="icon-sm" onClick={onClose}><X size={15} /></IconButton>
      </header>
      <ol class="min-h-0 flex-1 overflow-y-auto p-1.5">
        {list.map((t, i) => (
          <li key={t.key} class={cn('group flex items-center rounded-md hover:bg-hover', i < p.queue.position && 'opacity-55')}>
            <button type="button" aria-current={i === p.queue.position ? 'true' : undefined} class="min-w-0 flex-1 rounded-md px-2 py-1.25 text-left focus-visible:outline-2 focus-visible:outline-ring" onClick={() => p.jump(i)}>
              <span class={cn('block truncate', i === p.queue.position && 'font-medium text-accent')}>{t.title}</span>
              <span class="block truncate text-xs text-muted">{[t.artist, t.album].filter(Boolean).join(' · ')}</span>
            </button>
            <IconButton label={`Remove ${t.title} from the queue`} size="icon-sm" class="text-muted" onClick={() => p.removeAt(i)}><X size={13} /></IconButton>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function MiniPlayer() {
  const p = usePlayer()
  const [queueOpen, setQueueOpen] = useState(false)
  const [drag, setDrag] = useState<number | null>(null)
  const slot = useRef<HTMLDivElement>(null)
  const t = p.current
  const isVideo = t?.kind === 'video'
  useEffect(() => {
    p.setMiniSlot(isVideo ? slot.current : null)
    return () => p.setMiniSlot(null)
  }, [isVideo])
  if (!t) return null
  const total = p.duration ?? 0
  const time = drag ?? p.time
  const playing = p.state === 'playing' || p.state === 'loading'
  const muted = p.el.muted || p.el.volume === 0
  const video = p.video as HTMLVideoElement & { webkitSupportsFullscreen?: boolean; webkitEnterFullscreen?: () => void }
  return (
    <div role="region" aria-label="Player" class="relative flex h-15 items-center gap-3 border-t border-border bg-chrome px-3 select-none">
      {isVideo
        ? (
          // The film itself, or its cover while the film is on the Movies page.
          <div class="relative h-12 w-21 shrink-0 overflow-hidden rounded-md border border-border bg-black">
            <Cover src={t.image} size={84} icon={<Clapperboard size={18} />} class="absolute -top-4.5 left-0 border-0" />
            <div ref={slot} class="dk-mini-video absolute inset-0" />
          </div>
        )
        : <Cover src={t.image} size={44} icon={<Music2 size={18} />} />}
      <div class="w-55 min-w-25 shrink">
        <p class="dk-now truncate font-medium" title={t.title}>{t.title}</p>
        {p.error
          ? <p aria-live="assertive" class="truncate text-xs text-bad" title={p.error}>{p.error}</p>
          : <p class="truncate text-xs text-muted">{[t.artist, t.album].filter((x) => x && x !== t.title).join(' · ')}</p>}
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <IconButton label="Previous" onClick={() => p.prev()}><SkipBack size={16} /></IconButton>
        <IconButton label={playing ? 'Pause' : 'Play'} variant="primary" class="dk-play rounded-full" onClick={() => p.toggle()}>
          {p.state === 'loading' ? <Spinner size={15} /> : playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </IconButton>
        <IconButton label="Next" disabled={!p.queue.hasNext} onClick={() => p.next()}><SkipForward size={16} /></IconButton>
      </div>
      <span class="w-13 shrink-0 text-right text-xs text-muted tabular-nums">{formatTime(time)}</span>
      <input
        type="range" aria-label="Position" aria-valuetext={`${formatTime(time)} of ${formatTime(total)}`} class={cn(range, 'flex-1')} min={0} max={Math.max(1, Math.floor(total))} step={1} value={Math.floor(time)} disabled={!total}
        onInput={(e) => setDrag(Number((e.target as HTMLInputElement).value))}
        onChange={(e) => { p.seek(Number((e.target as HTMLInputElement).value)); setDrag(null) }}
      />
      <span class="w-13 shrink-0 text-xs text-muted tabular-nums">{formatTime(total || undefined)}</span>
      <div class="flex shrink-0 items-center gap-0.5">
        <IconButton label={muted ? 'Sound on' : 'Mute'} onClick={() => (p.el.volume === 0 ? p.setVolume(0.7) : p.setMuted(!p.el.muted))}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</IconButton>
        <input type="range" aria-label="Volume" class={cn(range, 'w-18')} min={0} max={1} step={0.05} value={muted ? 0 : p.el.volume} onInput={(e) => p.setVolume(Number((e.target as HTMLInputElement).value))} />
        {isVideo && video.webkitSupportsFullscreen && <IconButton label="Full screen" onClick={() => video.webkitEnterFullscreen?.()}><Maximize size={15} /></IconButton>}
        <IconButton label="Queue" class="dk-queue-btn" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}><ListMusic size={17} /></IconButton>
        <IconButton label="Stop and close the player" onClick={() => { setQueueOpen(false); p.clear() }}><X size={16} /></IconButton>
      </div>
      {queueOpen && <QueuePanel onClose={() => setQueueOpen(false)} />}
    </div>
  )
}
