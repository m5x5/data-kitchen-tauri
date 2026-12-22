/** Small pieces shared by the account menu, dialogs and settings. */
import type { JSX, Ref } from 'preact'
import { useEffect, useReducer } from 'preact/hooks'
import { cn } from '../../ui/kit'
import { accounts, type Account, type AccountStatus } from './accounts'

/** Dialog currently open (rendered by AccountsLayer). */
export type AccountDialog =
  | { kind: 'remember'; issuer?: string; webId?: string }
  | { kind: 'forget'; id: string }
  | { kind: 'assign'; uri: string }

let dialog: AccountDialog | null = null
const subs = new Set<() => void>()
export const accountDialog = {
  get current() { return dialog },
  open(d: AccountDialog) { dialog = d; subs.forEach((f) => f()) },
  close() { dialog = null; subs.forEach((f) => f()) },
}

/** Re-render on account and dialog changes. */
export function useAccounts() {
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    const f = () => force(0)
    const off = accounts.subscribe(f)
    subs.add(f)
    f() // see useStore: nothing may be missed between render and effect
    return () => { off(); subs.delete(f) }
  }, [])
  return accounts
}

export function hostOf(url: string): string {
  try { return new URL(url).host } catch { return url }
}

const STATUS: Record<AccountStatus, string> = {
  ready: 'Logged in', connecting: 'Logging in…', 'signed-out': 'Logged out', rejected: 'Login revoked', unreachable: 'Provider not reachable', locked: 'Keychain locked',
}
export function statusText(a: Account): string {
  return STATUS[a.status]
}

export function Avatar({ account }: { account: Account }) {
  return (
    <span aria-hidden="true" class={cn('grid size-7.5 shrink-0 place-items-center rounded-full text-sm font-semibold uppercase', account.status === 'ready' ? 'bg-accent-soft text-accent' : 'bg-chrome text-muted')}>
      {initial(account.webId)}
    </span>
  )
}
function initial(webId: string): string {
  try {
    const u = new URL(webId)
    const segs = u.pathname.split('/').filter(Boolean)
    return (segs.length > 2 ? segs[segs.length - 3] : u.hostname)[0] ?? '?'
  } catch {
    return '?'
  }
}

export function Select({ class: c, ...rest }: JSX.HTMLAttributes<HTMLSelectElement> & { value?: string; disabled?: boolean }) {
  return <select class={cn('h-8 min-w-0 rounded-[7px] border border-border bg-input px-2 text-base text-fg focus:border-accent focus:ring-3 focus:ring-ring focus:outline-none', c as string)} {...rest} />
}

/** Uncontrolled input read once on submit: what is typed never becomes component state. */
export function RawInput({ inputRef, ...rest }: { inputRef: Ref<HTMLInputElement>; id: string; type: 'email' | 'password'; disabled?: boolean }) {
  return <input ref={inputRef} autocomplete="off" spellcheck={false} class="h-8 min-w-0 rounded-[7px] border border-border bg-input px-2.5 text-base text-fg focus:border-accent focus:ring-3 focus:ring-ring focus:outline-none" {...rest} />
}
