/**
 * Finishing a silent session restore (refresh-token grant) that solid-logic gave up on.
 *
 * solid-logic races the restore against 5 s, and a restore aborted by a page reload or a network
 * hiccup leaves the app logged out although the stored session is still valid (the next start is
 * logged in again). This waits for the restore already in flight, then retries once. It never logs
 * out or clears the stored session: only an explicit logout does that.
 */

/** How long the silent restore may take before the app shows "logged out". */
export const RESTORE_TIMEOUT_MS = 20_000
export const RETRY_DELAY_MS = 1_500

/** localStorage key: set while a session exists, removed by an explicit logout. */
export const HAD_SESSION = 'dk.hadSession'

export interface RestorableSession {
  restore?: () => Promise<void>
}

type KV = Pick<Storage, 'getItem' | 'removeItem'>
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function finishRestore(
  session: RestorableSession | undefined,
  storage: KV,
  { wait = sleep, timeoutMs = RESTORE_TIMEOUT_MS, warn = (m: string) => console.warn(m) } = {},
): Promise<boolean> {
  if (typeof session?.restore !== 'function') return false
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // restore() returns the refresh already in flight, if any; otherwise it starts a new one.
      await Promise.race([
        session.restore(),
        wait(timeoutMs).then(() => { throw new Error('restore timed out') }),
      ])
      return true
    } catch (e) {
      const msg = String((e as Error)?.message ?? e)
      // Nothing stored and never logged in here: no retry.
      if (attempt === 0 && storage.getItem(HAD_SESSION) !== '1') return false
      warn(`[data-kitchen] session restore attempt ${attempt + 1} failed: ${msg}`)
      if (attempt === 0) await wait(RETRY_DELAY_MS)
    }
  }
  // Both attempts failed: the app shows "logged out" now. The stored session is left alone.
  storage.removeItem(HAD_SESSION)
  return false
}
