/** Questions before anything leaves the pod or enters it. No app state in here, so it can be tested. */

export const PATIENCE = 120_000

/** The person said no, or nothing. */
export class Declined extends Error {}

export interface Question {
  title: string
  detail?: string
  /** Where it would be written, in full: names alone can be the same in two places. */
  address?: string
  yes: string
}

export interface OpenQuestion extends Question {
  /** Only a click or key press by a person counts; scripts can send events, but not trusted ones. */
  answer: (yes: boolean, event: Pick<Event, 'isTrusted'>) => void
}

/** Resolves on yes. Rejects on no, on cancel, and when nobody answers in time. */
export function ask(q: Question, show: (open: OpenQuestion) => void, signal: AbortSignal, patience = PATIENCE): Promise<void> {
  const until = Date.now() + patience
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (error) reject(error)
      else resolve()
    }
    const late = () => settle(new Declined('No answer in time.'))
    const stop = () => settle(new Declined('Cancelled.'))
    const timer = setTimeout(late, patience)
    signal.addEventListener('abort', stop)
    if (signal.aborted) return stop()
    show({
      ...q,
      answer: (yes, event) => {
        if (!event.isTrusted) return
        // Timers are slowed down in hidden windows, so look at the clock as well.
        if (Date.now() >= until) late()
        else if (yes) settle()
        else stop()
      },
    })
  })
}

export const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`

export function sendQuestion(name: string, count: number, folder: boolean): Question {
  return {
    title: `Send ${name}, ${files(count)}, to the program on this Mac that calls itself Pod Archive?`,
    detail: `${folder ? 'Access rules are sent along. ' : ''}It has no key to prove that it is Pod Archive.`,
    yes: 'Send',
  }
}

/** Text from outside for the card: without control or direction characters, not too long. */
export function plainText(text: string, max = 300): string {
  const s = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\uFFFD')
  const c = [...s]
  return c.length > max ? `${c.slice(0, max / 2 - 2).join('')}…${c.slice(-max / 2 - 1).join('')}` : s
}

/** A path from the archive, readable. */
export function plainPath(path: string): string {
  let s = path
  try { s = decodeURIComponent(path) } catch { /* as written */ }
  return plainText(s, 80)
}

/** Like plainPath, and says when it is about the rules of a file rather than the file. */
export function plainItem(path: string): string {
  if (path === './') return 'The folder itself'
  return path.endsWith('.acl') ? `Access rules of ${plainPath(path.slice(0, -4)) || 'the folder itself'}` : plainPath(path) || 'The folder itself'
}

/** At most 100 names; a hostile archive could send any number. */
export function plainPaths(paths: string[]): string[] {
  const shown = paths.slice(0, 100).map(plainItem)
  return paths.length > shown.length ? [...shown, `and ${paths.length - shown.length} more`] : shown
}
