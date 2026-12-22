/** Settings: accounts and remembered logins, login providers, pod locations. */
import { useState } from 'preact/hooks'
import { ArrowDown, ArrowUp, CircleAlert, KeyRound, LogIn, LogOut, RotateCcw, Trash2, UserPlus, X } from 'lucide-preact'
import { useStore } from '../../store'
import { logout } from '../../solid'
import { DEFAULT_ISSUERS } from '../../core/config'
import { normalizeInput } from '../../core/issuer'
import { tabs } from '../../tabs'
import { Badge, Button, ErrorText, IconButton, Input, LinkButton, Muted, Section } from '../../ui/kit'
import { shortWebId } from '../../ui/App'
import { AccountSelect } from './AccountsLayer'
import { accounts } from './accounts'
import { move, podName, podPrefix, sameIssuer } from './routing'
import { accountDialog, Avatar, hostOf, statusText, useAccounts } from './parts'

const text = (e: unknown) => String((e as Error)?.message ?? e)
const row = 'flex items-center gap-2 border-b border-border py-2 last:border-0'

function MoveButtons({ i, n, name, onMove }: { i: number; n: number; name: string; onMove: (delta: number) => void }) {
  return <>
    <IconButton label={`Move ${name} up`} size="icon-sm" disabled={i === 0} onClick={() => onMove(-1)}><ArrowUp size={14} /></IconButton>
    <IconButton label={`Move ${name} down`} size="icon-sm" disabled={i === n - 1} onClick={() => onMove(1)}><ArrowDown size={14} /></IconButton>
  </>
}

function AccountList() {
  const s = useStore()
  const acc = useAccounts()
  const list = acc.list()
  const active = acc.active()?.webId
  return (
    <Section title="Accounts" id="accounts">
      <Muted>Several WebIDs can be logged in at once. Each login is only sent to the pods of its own account; everything else is read without a login.</Muted>
      {!list.length && <p class="my-3 text-base">Nobody is logged in.</p>}
      <ul class="my-1">
        {list.map((a) => (
          <li key={a.webId} class={row} data-account={a.webId} data-status={a.status}>
            <Avatar account={a} />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 text-base font-medium"><LinkButton class="truncate" onClick={() => tabs.go(a.webId)} title={a.webId}>{shortWebId(a.webId)}</LinkButton>{a.webId === active && <Badge>active</Badge>}{a.rememberedId && <Badge tone="ok">remembered</Badge>}</div>
              <div class="text-xs text-muted">{statusText(a)} · {hostOf(a.issuer)}{a.createdAt ? ` · remembered since ${new Date(a.createdAt * 1000).toLocaleDateString()}` : ''}</div>
              {a.message && <div class="text-xs text-warn">{a.message}</div>}
              {a.pods.length > 0 && <div class="truncate text-xs text-muted" title={a.pods.join('\n')}>Pods: {a.pods.map(podName).join(', ')}</div>}
            </div>
            {a.status === 'ready' && a.webId !== active && <Button size="sm" onClick={() => acc.setActive(a.webId)}>Make active</Button>}
            {a.status === 'ready' && <Button size="sm" variant="ghost" onClick={() => logout(a.webId)}><LogOut size={13} />Log out</Button>}
            {a.rememberedId && ['rejected', 'locked'].includes(a.status) && <Button size="sm" onClick={() => accountDialog.open({ kind: 'remember', issuer: a.issuer, webId: a.webId })}><LogIn size={13} />Log in again…</Button>}
            {a.rememberedId && ['signed-out', 'unreachable'].includes(a.status) && <Button size="sm" onClick={() => acc.signIn(a.rememberedId!).catch((e) => s.toast('error', text(e)))}><LogIn size={13} />Log in</Button>}
            {a.rememberedId
              ? <Button size="sm" variant="danger" class="dk-forget" onClick={() => accountDialog.open({ kind: 'forget', id: a.rememberedId! })}><Trash2 size={13} />Forget…</Button>
              : <Button size="sm" onClick={() => accountDialog.open({ kind: 'remember', issuer: a.issuer, webId: a.webId })}><KeyRound size={13} />Remember…</Button>}
          </li>
        ))}
      </ul>
      <div class="mt-2 flex flex-wrap gap-2">
        <Button class="dk-add-account" onClick={() => accountDialog.open({ kind: 'remember' })}><UserPlus size={14} />Add an account…</Button>
        <Button variant="ghost" onClick={() => s.setUi({ loginOpen: true })}><LogIn size={14} />Log in on a provider's page…</Button>
      </div>
      <Muted class="mt-2 text-sm">Remembered logins are app logins in your macOS Keychain, not passwords. Providers without Community Solid Server's account interface only offer the login on their own page, one at a time.</Muted>
    </Section>
  )
}

function AddForm(props: { label: string; placeholder: string; button: string; onAdd: (uri: string, name: string) => void }) {
  const [uri, setUri] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <form class="mt-2" onSubmit={(e) => {
      e.preventDefault()
      try { props.onAdd(uri, name.trim()); setUri(''); setName(''); setError(null) } catch (err) { setError(text(err)) }
    }}>
      <div class="flex items-center gap-2">
        <Input mono class="flex-[2]" aria-label={props.label} placeholder={props.placeholder} value={uri} onInput={(e) => { setUri((e.target as HTMLInputElement).value); setError(null) }} />
        <Input class="flex-1" aria-label={`Name (${props.label})`} placeholder="Name (optional)" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <Button type="submit" disabled={!uri.trim()}>{props.button}</Button>
      </div>
      {error && <div class="mt-1.5"><ErrorText><CircleAlert size={14} />{error}</ErrorText></div>}
    </form>
  )
}

function Providers() {
  const s = useStore()
  const list = s.config.issuers
  const add = (raw: string, name: string) => {
    const uri = normalizeInput(raw)
    if (!uri.startsWith('https:')) throw new Error('A provider address must start with https://')
    if (list.some((i) => sameIssuer(i.uri, uri))) throw new Error('This provider is already in the list')
    s.setConfig({ issuers: [...list, { name: name || hostOf(uri), uri }] })
  }
  return (
    <Section title="Login providers" id="login">
      <Muted>Offered in the login dialog, in this order.</Muted>
      <ul class="my-1" data-testid="providers">
        {list.map((p, i) => (
          <li key={p.uri} class={row}>
            <span class="min-w-0 flex-1"><span class="block truncate text-base">{p.name}</span><span class="block truncate text-xs text-muted">{p.uri}</span></span>
            <MoveButtons i={i} n={list.length} name={p.name} onMove={(d) => s.setConfig({ issuers: move(list, i, d) })} />
            <IconButton label={list.length === 1 ? 'The last provider cannot be removed' : `Remove ${p.name}`} size="icon-sm" variant="danger" disabled={list.length === 1} onClick={() => s.setConfig({ issuers: list.filter((x) => x !== p) })}><X size={14} /></IconButton>
          </li>
        ))}
      </ul>
      <AddForm label="Provider address" placeholder="https://idp.example/" button="Add provider" onAdd={add} />
      <Button variant="ghost" class="mt-2" onClick={() => s.setConfig({ issuers: DEFAULT_ISSUERS.map((i) => ({ ...i })) })}><RotateCcw size={14} />Default providers</Button>
    </Section>
  )
}

function Locations() {
  const s = useStore()
  const acc = useAccounts()
  const list = s.config.podLocations
  const derived = acc.pods().filter((p) => !p.saved)
  const fail = (e: unknown) => s.toast('error', text(e))
  const add = (raw: string, name: string) => {
    const uri = podPrefix(/^https?:/i.test(raw.trim()) ? raw : `https://${raw.trim()}`)
    if (list.some((l) => l.uri === uri)) throw new Error('This pod is already in the list')
    s.setConfig({ podLocations: [...list, { uri, name: name || podName(uri) }] })
  }
  const auto = (uri: string) => { const a = accounts.accountFor(uri); return `Automatic: ${a ? shortWebId(a.webId) : 'without a login'}` }
  return (
    <Section title="Pod locations" id="pods">
      <Muted>Pods you work with, and which account reads and writes them. “Automatic” uses the account the pod belongs to.</Muted>
      <ul class="my-1" data-testid="locations">
        {list.map((l, i) => (
          <li key={l.uri} class={row}>
            <span class="min-w-0 flex-1"><span class="block truncate text-base">{l.name}</span><span class="block truncate text-xs text-muted">{l.uri}</span></span>
            <AccountSelect class="w-52" aria-label={`Account for ${l.name}`} value={l.account ?? ''} auto={l.account ? 'Automatic' : auto(l.uri)} onChange={(v) => acc.assign(l.uri, v || undefined).catch(fail)} />
            <MoveButtons i={i} n={list.length} name={l.name} onMove={(d) => s.setConfig({ podLocations: move(list, i, d) })} />
            <IconButton label={`Remove ${l.name}`} size="icon-sm" variant="danger" onClick={() => acc.removeLocation(l.uri).catch(fail)}><X size={14} /></IconButton>
          </li>
        ))}
        {derived.map((p) => (
          <li key={p.uri} class={row}>
            <span class="min-w-0 flex-1"><span class="block truncate text-base">{p.name}</span><span class="block truncate text-xs text-muted">{p.uri}</span></span>
            <span class="text-sm text-muted">{p.account ? `as ${shortWebId(p.account.webId)}` : 'without a login'}</span>
            <Button size="sm" variant="ghost" onClick={() => s.setConfig({ podLocations: [...list, { uri: p.uri, name: p.name }] })}>Add to my list</Button>
          </li>
        ))}
      </ul>
      {!list.length && !derived.length && <p class="my-3 text-base">No pods yet.</p>}
      <AddForm label="Pod address" placeholder="https://pod.example/alice/" button="Add pod" onAdd={add} />
    </Section>
  )
}

export function AccountsSettings() {
  return <><AccountList /><Providers /><Locations /></>
}
