/** The play queue: what plays, in which order. No audio in here, so it can be tested on its own. */
export class Queue<T extends { key: string }> {
  items: T[] = []
  shuffled = false
  /** Play order as indexes into `items`. */
  private order: number[] = []
  /** Position in `order`; -1 while empty. */
  private pos = -1

  constructor(private readonly random: () => number = Math.random) {}

  get current(): T | undefined { return this.items[this.order[this.pos]] }
  get currentIndex(): number { return this.order[this.pos] ?? -1 }
  get hasNext(): boolean { return this.pos >= 0 && this.pos < this.order.length - 1 }
  get hasPrev(): boolean { return this.pos > 0 }
  /** Items in the order they play. */
  get upcoming(): T[] { return this.order.map((i) => this.items[i]) }
  get position(): number { return this.pos }

  /** Replace everything and start at `start` (or anywhere, when shuffling without a chosen start). */
  set(items: T[], start?: number): void {
    this.items = [...items]
    this.order = items.map((_, i) => i)
    if (!items.length) { this.pos = -1; return }
    const first = Math.min(Math.max(start ?? (this.shuffled ? Math.floor(this.random() * items.length) : 0), 0), items.length - 1)
    this.pos = first
    if (this.shuffled) this.reshuffle()
  }

  /** Append, skipping what is already in the queue. Returns how many were added. */
  add(items: T[]): number {
    const have = new Set(this.items.map((i) => i.key))
    let n = 0
    for (const i of items) {
      if (have.has(i.key)) continue
      have.add(i.key)
      this.order.push(this.items.push(i) - 1)
      n++
    }
    if (this.pos === -1 && this.items.length) this.pos = 0
    return n
  }

  next(): T | undefined {
    if (!this.hasNext) return undefined
    this.pos++
    return this.current
  }
  prev(): T | undefined {
    if (!this.hasPrev) return undefined
    this.pos--
    return this.current
  }
  /** Jump to a place in the play order. */
  jump(pos: number): T | undefined {
    if (pos < 0 || pos >= this.order.length) return undefined
    this.pos = pos
    return this.current
  }

  /** Remove by place in the play order. Returns true if it was the current item. */
  removeAt(pos: number): boolean {
    if (pos < 0 || pos >= this.order.length) return false
    const [index] = this.order.splice(pos, 1)
    this.items.splice(index, 1)
    this.order = this.order.map((i) => (i > index ? i - 1 : i))
    const wasCurrent = pos === this.pos
    if (pos < this.pos) this.pos--
    if (this.pos >= this.order.length) this.pos = this.order.length - 1
    return wasCurrent
  }

  clear(): void {
    this.items = []
    this.order = []
    this.pos = -1
  }

  /** On: the current item stays, the others follow in random order. Off: back to the list's order. */
  setShuffle(on: boolean): void {
    this.shuffled = on
    if (this.pos === -1) return
    if (on) return this.reshuffle()
    const cur = this.currentIndex
    this.order = this.items.map((_, i) => i)
    this.pos = cur
  }

  private reshuffle(): void {
    const cur = this.currentIndex
    const rest = this.items.map((_, i) => i).filter((i) => i !== cur)
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1))
      ;[rest[i], rest[j]] = [rest[j], rest[i]]
    }
    this.order = [cur, ...rest]
    this.pos = 0
  }
}
