/**
 * Sends the window's errors and warnings to the app's log file (src-tauri/src/applog.rs, which also
 * takes out credentials). Limited, so that a page in a loop cannot flood the file.
 */
export interface LogLine { level: 'error' | 'warn'; text: string }

export function toText(args: unknown[]): string {
  return args.map((a) => {
    if (a instanceof Error) return a.stack?.includes(a.message) ? a.stack : `${a.name}: ${a.message}${a.stack ? '\n' + a.stack : ''}`
    if (typeof a === 'string') return a
    try { return JSON.stringify(a) ?? String(a) } catch { return String(a) }
  }).join(' ').slice(0, 4000)
}

export function createMirror(send: (lines: LogLine[]) => void, perSecond = 20, later: (f: () => void, ms: number) => unknown = setTimeout) {
  let queue: LogLine[] = []
  let dropped = 0
  let waiting = false
  const flush = () => {
    waiting = false
    if (dropped) queue.push({ level: 'warn', text: `${dropped} more messages left out` })
    const lines = queue
    queue = []
    dropped = 0
    if (lines.length) send(lines)
  }
  return (level: LogLine['level'], args: unknown[]) => {
    if (queue.length >= perSecond) dropped++
    else queue.push({ level, text: toText(args) })
    if (!waiting) { waiting = true; later(flush, 1000) }
  }
}

export function installMirror(send: (lines: LogLine[]) => void): void {
  const add = createMirror(send)
  for (const level of ['error', 'warn'] as const) {
    const orig = console[level].bind(console)
    console[level] = (...a: unknown[]) => { orig(...a); try { add(level, a) } catch { /* logging never breaks the app */ } }
  }
  window.addEventListener('error', (e) => add('error', ['uncaught', e.error ?? e.message]))
  window.addEventListener('unhandledrejection', (e) => add('error', ['unhandled rejection', e.reason]))
}
