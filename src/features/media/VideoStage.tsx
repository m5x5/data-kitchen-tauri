import { useLayoutEffect, useRef } from 'preact/hooks'
import { cn } from '../../ui/kit'
import { player } from './player'
import { usePlayer } from './usePlayer'

/** The big picture on the Movies page. While the page is hidden, the picture moves to the player bar. */
export function VideoStage() {
  const slot = useRef<HTMLDivElement>(null)
  const p = usePlayer(true)
  const on = p.current?.kind === 'video'
  useLayoutEffect(() => player.addStage(slot.current!), [])
  return <div ref={slot} class={cn('dk-video-stage aspect-video max-h-[52vh] w-full bg-black', !on && 'hidden')} />
}
