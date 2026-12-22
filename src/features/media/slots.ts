/** At most `limit` things at once; the rest wait in line. Used for covers, so that they do not hold up answers and films from the same server. */
export class Slots {
  private free: number
  private line: (() => void)[] = []
  constructor(limit: number) { this.free = limit }

  /** Calls `start` when there is room. Returns a function to call when done or no longer wanted. */
  take(start: () => void): () => void {
    let state: 'waiting' | 'running' | 'over' = 'waiting'
    const run = () => { state = 'running'; start() }
    if (this.free > 0) { this.free--; run() } else this.line.push(run)
    return () => {
      if (state === 'waiting') this.line = this.line.filter((x) => x !== run)
      else if (state === 'running') { const next = this.line.shift(); if (next) next(); else this.free++ }
      state = 'over'
    }
  }
}
