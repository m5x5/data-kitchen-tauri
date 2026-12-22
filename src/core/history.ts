/** Per-tab navigation history (back / forward), like a browser's session history. */
export interface HistorySnapshot {
  entries: string[]
  index: number
}

export const MAX_HISTORY = 100

export class TabHistory {
  entries: string[]
  index: number

  constructor(snapshot?: Partial<HistorySnapshot>) {
    const entries = Array.isArray(snapshot?.entries) ? snapshot!.entries.filter((e) => typeof e === 'string' && e) : []
    this.entries = entries
    const idx = typeof snapshot?.index === 'number' ? snapshot.index : entries.length - 1
    this.index = Math.min(Math.max(idx, entries.length ? 0 : -1), entries.length - 1)
  }

  get current(): string | null {
    return this.index >= 0 ? this.entries[this.index] : null
  }

  get canBack(): boolean { return this.index > 0 }
  get canForward(): boolean { return this.index < this.entries.length - 1 }

  /** Visit a new URI: drops forward entries. Visiting the current URI again is a no-op. */
  push(uri: string): void {
    if (this.current === uri) return
    this.entries = this.entries.slice(0, this.index + 1)
    this.entries.push(uri)
    if (this.entries.length > MAX_HISTORY) this.entries = this.entries.slice(this.entries.length - MAX_HISTORY)
    this.index = this.entries.length - 1
  }

  /** Replace the current entry (e.g. a redirect from /foo to /foo/). */
  replace(uri: string): void {
    if (this.index < 0) return this.push(uri)
    this.entries[this.index] = uri
  }

  back(): string | null {
    if (!this.canBack) return null
    this.index--
    return this.current
  }

  forward(): string | null {
    if (!this.canForward) return null
    this.index++
    return this.current
  }

  /** Go to an absolute position (history menu). */
  go(index: number): string | null {
    if (index < 0 || index >= this.entries.length) return null
    this.index = index
    return this.current
  }

  snapshot(): HistorySnapshot {
    return { entries: [...this.entries], index: this.index }
  }
}
