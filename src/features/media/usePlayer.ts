import { useEffect, useState } from 'preact/hooks'
import { player } from './player'

/** Re-renders on every change; `slow` skips the time updates (for lists). */
export function usePlayer(slow = false): typeof player {
  const [, force] = useState(0)
  useEffect(() => {
    let last = ''
    const f = () => {
      const now = `${player.current?.key}|${player.state}|${player.queue.items.length}|${player.queue.shuffled}`
      if (slow && now === last) return
      last = now
      force((n) => n + 1)
    }
    const off = player.subscribe(f)
    f()
    return off
  }, [slow])
  return player
}
