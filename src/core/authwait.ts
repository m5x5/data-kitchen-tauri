/**
 * Waiting for a login or session restore that may be held up by macOS.
 *
 * WebKit keeps the key that protects the stored login key (DPoP) in the login keychain. After an
 * update of an ad-hoc signed build macOS asks the user before the new build may read it, and the
 * login waits until the dialog is answered. After `slowMs` the app says so (onSlow), and the user
 * can stop waiting (cancel); the login itself goes on and still updates the app if it finishes.
 */
export const AUTH_SLOW_MS = 8_000

export type AuthWait<T> = { outcome: 'done'; value: T } | { outcome: 'cancelled' }

export function waitWithSlowHint<T>(
  work: Promise<T>,
  { slowMs = AUTH_SLOW_MS, onSlow }: { slowMs?: number; onSlow: () => void },
): { result: Promise<AuthWait<T>>; cancel: () => void } {
  let cancel = () => {}
  const cancelled = new Promise<AuthWait<T>>((resolve) => { cancel = () => resolve({ outcome: 'cancelled' }) })
  const timer = setTimeout(onSlow, slowMs)
  const result = Promise.race([work.then((value) => ({ outcome: 'done' as const, value })), cancelled])
    .finally(() => clearTimeout(timer))
  return { result, cancel }
}
