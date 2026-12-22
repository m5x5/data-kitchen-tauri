/** Dialogs of the accounts feature and the offer to remember a login. Mounted once by App. */
import { useEffect, useRef, useState } from 'preact/hooks'
import { CircleAlert, KeyRound, Trash2, Waypoints } from 'lucide-preact'
import { store, useStore } from '../../store'
import { login } from '../../solid'
import { shortWebId } from '../../ui/App'
import { Banner, Button, Code, Dialog, ErrorText, Field, Input, Muted, Spinner } from '../../ui/kit'
import { inTauri } from '../../backend'
import { ANONYMOUS, accounts } from './accounts'
import { podPrefix, podRootOfWebId, sameIssuer } from './routing'
import { accountDialog, hostOf, RawInput, Select, useAccounts, type AccountDialog } from './parts'

const text = (e: unknown) => String((e as Error)?.message ?? e)

/** Take the password out of its field: it goes to Rust once and stays nowhere in the page. */
function takeSecret(el: HTMLInputElement | null): string {
  const v = el?.value ?? ''
  if (el) el.value = ''
  return v
}

function RememberDialog({ d }: { d: Extract<AccountDialog, { kind: 'remember' }> }) {
  const s = useStore()
  const [issuer, setIssuer] = useState(d.issuer ?? s.config.lastIssuer ?? s.config.issuers[0]?.uri ?? '')
  const [support, setSupport] = useState<{ supported: boolean; reason: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [choice, setChoice] = useState<{ flow: string; webIds: string[] } | null>(null)
  const email = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const options = s.config.issuers.some((i) => sameIssuer(i.uri, issuer)) || !issuer ? s.config.issuers : [{ name: hostOf(issuer), uri: issuer }, ...s.config.issuers]

  useEffect(() => {
    let current = true
    setSupport(null)
    setError(null)
    if (issuer) accounts.probe(issuer).catch((e) => ({ supported: false, reason: text(e) })).then((r) => { if (current) setSupport(r) })
    return () => { current = false }
  }, [issuer])
  useEffect(() => { if (support?.supported) email.current?.focus() }, [support])

  const finish = (r: Awaited<ReturnType<typeof accounts.remember>>) => {
    if (r.status === 'chooseWebId') return setChoice(r)
    accounts.setActive(r.account.webId)
    accountDialog.close()
    s.toast('success', `${shortWebId(r.account.webId)} stays logged in on this Mac`)
  }
  const attempt = async (f: () => ReturnType<typeof accounts.remember>) => {
    setBusy(true)
    setError(null)
    try { finish(await f()) } catch (e) { setError(text(e)) } finally { setBusy(false) }
  }
  const submit = (e: Event) => {
    e.preventDefault()
    const mail = email.current?.value.trim() ?? ''
    const secret = takeSecret(password.current)
    if (!mail || !secret) return setError('Enter the e-mail and password of your account.')
    void attempt(() => accounts.remember(issuer, mail, secret, d.webId ?? null))
  }

  return (
    <Dialog id="dk-remember" title={d.webId ? 'Remember this login' : 'Add an account'} icon={<KeyRound size={18} />} onClose={accountDialog.close}>
      <Muted class="mb-1 text-base">{d.webId
        ? <>Data Kitchen logs you in as <Code>{shortWebId(d.webId)}</Code> by itself from now on.</>
        : <>The account stays logged in next to your other ones, also after a restart.</>}</Muted>
      <Field label="Provider">
        <Select id="dk-remember-issuer" value={issuer} disabled={!!d.webId || busy || !!choice} onChange={(e) => setIssuer((e.target as HTMLSelectElement).value)}>
          {options.map((i) => <option key={i.uri} value={i.uri}>{i.name === hostOf(i.uri) ? i.name : `${i.name} (${hostOf(i.uri)})`}</option>)}
        </Select>
      </Field>
      {!support && issuer && <Muted class="flex items-center gap-2 text-base"><Spinner /> Asking {hostOf(issuer)}…</Muted>}
      {support && !support.supported && (
        <div data-testid="remember-unsupported">
          <ErrorText><CircleAlert size={14} />{support.reason}</ErrorText>
          <Muted class="mt-2 text-base">Remembering needs a provider that can issue a separate, revocable login for this app (Community Solid Server 7 or newer). At other providers you log in on their own page; only one such login can be active at a time.</Muted>
          <div class="mt-3 flex justify-end"><Button variant="primary" disabled={busy} onClick={() => { setBusy(true); login(issuer).catch((e) => { setError(text(e)); setBusy(false) }) }}>Log in on the provider's page</Button></div>
        </div>
      )}
      {support?.supported && !choice && (
        <form onSubmit={submit}>
          <Field label="Account e-mail"><RawInput inputRef={email} id="dk-remember-email" type="email" disabled={busy} /></Field>
          <Field label="Account password"><RawInput inputRef={password} id="dk-remember-password" type="password" disabled={busy} /></Field>
          <Muted class="text-sm">The password goes to {hostOf(issuer)} once and is not stored. It creates an app login that can only be used by Data Kitchen; it is kept in your macOS Keychain until you forget it here or delete it at the provider.</Muted>
          <div class="mt-3 flex items-center justify-end gap-2">
            <Button onClick={accountDialog.close}>Cancel</Button>
            <Button type="submit" variant="primary" id="dk-remember-submit" disabled={busy}>{busy ? <Spinner /> : 'Stay logged in'}</Button>
          </div>
        </form>
      )}
      {choice && (
        <div class="mt-2 flex flex-col gap-1.5" data-testid="choose-webid">
          <p class="text-base">This account has several WebIDs. Which one should Data Kitchen use?</p>
          {choice.webIds.map((w) => <Button key={w} disabled={busy} onClick={() => attempt(() => accounts.rememberPick(choice.flow, w))}><span class="truncate">{w}</span></Button>)}
        </div>
      )}
      {error && <div class="mt-2" data-testid="remember-error"><ErrorText><CircleAlert size={14} />{error}</ErrorText></div>}
    </Dialog>
  )
}

function ForgetDialog({ id }: { id: string }) {
  const s = useStore()
  const account = useAccounts().list().find((a) => a.rememberedId === id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const password = useRef<HTMLInputElement>(null)
  useEffect(() => password.current?.focus(), [])
  if (!account) return null
  const dead = account.status === 'rejected'
  const run = async (localOnly: boolean) => {
    const secret = takeSecret(password.current)
    if (!localOnly && !dead && !secret) return setError('Enter the account password, or remove the login from this Mac only.')
    setBusy(true)
    setError(null)
    try {
      const r = await accounts.forget(id, secret || null, localOnly)
      if (r.status === 'revokeFailed') return setError(`Not revoked: ${r.message} Nothing was deleted.`)
      accountDialog.close()
      s.toast(r.revoked ? 'success' : 'info', r.message ?? 'Login revoked at the provider and deleted from this Mac', r.message ? 12000 : undefined)
    } catch (e) {
      setError(text(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog id="dk-forget" title="Forget this login" icon={<Trash2 size={18} />} onClose={accountDialog.close}>
      <form onSubmit={(e) => { e.preventDefault(); void run(false) }}>
        <p class="text-base"><Code>{account.webId}</Code></p>
        {dead
          ? <Muted class="mt-2 text-base">{hostOf(account.issuer)} no longer accepts this login. Only the entry on this Mac is left to delete.</Muted>
          : <>
            <Muted class="mt-2 text-base">The app login is revoked at {hostOf(account.issuer)} and deleted from your Keychain. The provider wants your account password for that; it is used once and not stored.</Muted>
            <Field label={`Password of ${account.email ?? 'the account'}`}><RawInput inputRef={password} id="dk-forget-password" type="password" disabled={busy} /></Field>
          </>}
        {error && <div class="mb-2" data-testid="forget-error"><ErrorText><CircleAlert size={14} />{error}</ErrorText></div>}
        <div class="mt-3 flex items-center justify-end gap-2">
          {!dead && <Button variant="danger" id="dk-forget-local" class="mr-auto" disabled={busy} title="The login keeps working at the provider until you delete it there" onClick={() => run(true)}>Remove from this Mac only</Button>}
          <Button onClick={accountDialog.close}>Cancel</Button>
          <Button type="submit" variant="primary" id="dk-forget-submit" disabled={busy}>{busy ? <Spinner /> : dead ? 'Delete' : 'Revoke and forget'}</Button>
        </div>
      </form>
    </Dialog>
  )
}

/** Best guess for "the pod this page is in"; the user can correct it. */
function guessPod(uri: string): string {
  const known = accounts.pods().find((p) => uri.startsWith(p.uri))
  if (known) return known.uri
  const root = podRootOfWebId(uri.split('#')[0])
  if (root) return root
  const u = new URL(uri)
  const first = u.pathname.split('/').filter(Boolean)
  return `${u.origin}/${first.length > 1 || (first.length === 1 && u.pathname.endsWith('/')) ? first[0] + '/' : ''}`
}

function AssignDialog({ uri }: { uri: string }) {
  const acc = useAccounts()
  const [pod, setPod] = useState(() => guessPod(uri))
  const [who, setWho] = useState(() => acc.explicit(uri) ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      podPrefix(pod)
      await acc.assign(pod, who || undefined)
      accountDialog.close()
    } catch (err) {
      setError(text(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog id="dk-assign" title="Account for this pod" icon={<Waypoints size={18} />} onClose={accountDialog.close}>
      <form onSubmit={save}>
        <Field label="Pod address" hint="The account's login is sent to this address and everything below it."><Input mono value={pod} onInput={(e) => setPod((e.target as HTMLInputElement).value)} /></Field>
        <Field label="Read and write it as"><AccountSelect value={who} onChange={setWho} /></Field>
        {error && <ErrorText><CircleAlert size={14} />{error}</ErrorText>}
        <div class="mt-3 flex justify-end gap-2">
          <Button onClick={accountDialog.close}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? <Spinner /> : 'Save'}</Button>
        </div>
      </form>
    </Dialog>
  )
}

export function AccountSelect({ value, onChange, auto = 'Automatic', ...rest }: { value: string; onChange: (v: string) => void; auto?: string; class?: string; 'aria-label'?: string }) {
  const list = useAccounts().list()
  return (
    <Select {...rest} value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      <option value="">{auto}</option>
      {list.map((a) => <option key={a.webId} value={a.webId}>{shortWebId(a.webId)}</option>)}
      {value && value !== ANONYMOUS && !list.some((a) => a.webId === value) && <option value={value}>{shortWebId(value)} (not logged in)</option>}
      <option value={ANONYMOUS}>Nobody (read without a login)</option>
    </Select>
  )
}

/** After a normal login at a provider that supports it: offer once to remember it. */
function RememberOffer() {
  useStore()
  const acc = useAccounts()
  const a = acc.list().find((x) => x.session && !x.rememberedId)
  const issuer = a?.issuer && !acc.declined(a.issuer) ? a.issuer : null
  const [offer, setOffer] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    setOffer(null)
    if (issuer && inTauri) acc.probe(issuer).then((r) => { if (current && r.supported) setOffer(issuer) }).catch(() => { /* no offer */ })
    return () => { current = false }
  }, [issuer])
  if (!a || offer !== a.issuer || store.auth.busy) return null
  return (
    <Banner tone="info" icon={<KeyRound size={15} />} actions={<>
      <Button size="sm" variant="primary" class="dk-remember-offer" onClick={() => accountDialog.open({ kind: 'remember', issuer: a.issuer, webId: a.webId })}>Remember…</Button>
      <Button size="sm" variant="ghost" onClick={() => acc.decline(a.issuer)}>No thanks</Button>
    </>}>Stay logged in as <code>{shortWebId(a.webId)}</code> on this Mac, next to other accounts?</Banner>
  )
}

export function AccountsLayer() {
  useAccounts()
  const d = accountDialog.current
  return (
    <>
      <RememberOffer />
      {d?.kind === 'remember' && <RememberDialog key={`${d.issuer} ${d.webId}`} d={d} />}
      {d?.kind === 'forget' && <ForgetDialog id={d.id} />}
      {d?.kind === 'assign' && <AssignDialog uri={d.uri} />}
    </>
  )
}
