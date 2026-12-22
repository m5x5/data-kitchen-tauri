import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Search, ArrowRight, KeyRound, CircleAlert } from 'lucide-preact'
import { store, useStore } from '../store'
import { filterIssuers, type Discovery } from '../core/issuer'
import { discoverLogin, login } from '../solid'
import { accounts } from '../features/accounts/accounts'
import { accountDialog, hostOf, statusText } from '../features/accounts/parts'
import { shortWebId } from './App'
import { Badge, Button, Dialog, ErrorText, Input, Muted, Spinner, cn } from './kit'

/** Provider picker: search the list, or type an issuer URL or a WebID (issuer read from the profile). */
export function LoginDialog() {
  const s = useStore()
  const [q, setQ] = useState('')
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<Discovery | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const list = useMemo(() => filterIssuers(s.config.issuers, q), [s.config.issuers, q])
  useEffect(() => searchRef.current?.focus(), [])
  const close = () => store.setUi({ loginOpen: false })
  const waiting = accounts.list().filter((a) => a.rememberedId && ['signed-out', 'unreachable'].includes(a.status))
  const signIn = async (id: string) => {
    setBusy(id)
    await accounts.signIn(id).catch((e) => setError(String(e)))
    setBusy(null)
    if (accounts.list().find((a) => a.rememberedId === id)?.status === 'ready') close()
  }

  const go = async (issuer: string) => {
    setBusy(issuer)
    setError(null)
    try {
      await login(issuer)
      // The window now navigates to the identity provider.
    } catch (e) {
      setError((e as Error).message ?? String(e))
      setBusy(null)
    }
  }

  const discoverTyped = async (e: Event) => {
    e.preventDefault()
    if (!typed.trim()) return
    setBusy('discover')
    setError(null)
    setFound(null)
    try {
      const d = await discoverLogin(typed)
      setFound(d)
      if (d.kind === 'issuer') await go(d.issuer)
      else if (d.issuers.length === 1) await go(d.issuers[0])
      else setBusy(null)
    } catch (err) {
      setError((err as Error).message)
      setBusy(null)
    }
  }

  return (
    <Dialog id="dk-login" class="dk-login" title="Log in with Solid" icon={<KeyRound size={18} />} onClose={close}>
      <Muted class="mb-3 text-base">Choose your identity provider. Data Kitchen uses Solid-OIDC: you sign in on the provider's own page and come back here.</Muted>
      {waiting.length > 0 && (
        <div class="mb-3 flex flex-col gap-1.5" data-testid="remembered-logins">
          {waiting.map((a) => (
            <Button key={a.rememberedId} variant="primary" disabled={!!busy} onClick={() => signIn(a.rememberedId!)} title={a.message ?? a.webId}>
              {busy === a.rememberedId ? <Spinner /> : null}Log in as {shortWebId(a.webId)} ({a.status === 'unreachable' ? statusText(a) : hostOf(a.issuer)})
            </Button>
          ))}
        </div>
      )}
      <label class="flex h-8.5 items-center gap-1.5 rounded-lg border border-border px-2.5 text-muted focus-within:border-accent focus-within:ring-3 focus-within:ring-ring">
        <Search size={14} />
        <input ref={searchRef} class="flex-1 bg-transparent text-base text-fg outline-none placeholder:text-muted" placeholder="Search providers" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} aria-label="Search providers" />
      </label>
      <ul class="my-2 max-h-65 overflow-auto" role="listbox">
        {list.map((i) => (
          <li key={i.uri}>
            <button
              type="button"
              class={cn('dk-issuer grid w-full grid-cols-[auto_1fr_auto] items-center gap-2.5 rounded-lg px-2.5 py-2 text-left enabled:hover:bg-hover disabled:opacity-60', i.uri === s.config.lastIssuer && 'bg-accent-soft')}
              disabled={!!busy}
              onClick={() => go(i.uri)}
              data-issuer={i.uri}
            >
              <span class="font-medium">{i.name}</span>
              <span class="truncate text-sm text-muted">{i.uri}</span>
              {busy === i.uri ? <Spinner size={15} /> : i.uri === s.config.lastIssuer ? <Badge>last used</Badge> : <ArrowRight size={15} />}
            </button>
          </li>
        ))}
        {!list.length && <li class="p-2.5 text-base text-muted">No provider matches “{q}”. Type its address below.</li>}
      </ul>
      <form class="mt-1 border-t border-border pt-3" onSubmit={discoverTyped}>
        <label for="dk-typed-issuer" class="mb-1.5 block text-sm text-muted">Or enter an identity provider or your WebID</label>
        <div class="flex items-center gap-2">
          <Input id="dk-typed-issuer" class="flex-1" placeholder="https://idp.example/  or  https://you.example/profile/card#me" value={typed} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
          <Button type="submit" variant="primary" disabled={!typed.trim() || !!busy}>{busy === 'discover' ? <Spinner /> : 'Continue'}</Button>
        </div>
      </form>
      <div class="mt-3 border-t border-border pt-3">
        <Button variant="ghost" class="dk-login-remember" onClick={() => { close(); accountDialog.open({ kind: 'remember' }) }}><KeyRound size={14} />Add an account that stays logged in…</Button>
      </div>
      {found?.kind === 'webid' && found.issuers.length > 1 && (
        <div class="mt-2.5 flex flex-col gap-1.5 text-base">
          <p>{found.webId} can log in at:</p>
          {found.issuers.map((i) => <Button key={i} onClick={() => go(i)}>{i}</Button>)}
        </div>
      )}
      {(error || s.auth.error) && <div class="mt-2"><ErrorText><CircleAlert size={14} />{error || s.auth.error}</ErrorText></div>}
    </Dialog>
  )
}
