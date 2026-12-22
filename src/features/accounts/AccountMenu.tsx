import { Check, Copy, IdCard, KeyRound, LogIn, LogOut, Settings, TriangleAlert, User, UserPlus, Waypoints } from 'lucide-preact'
import { useStore } from '../../store'
import { tabs } from '../../tabs'
import { logout } from '../../solid'
import { openPage, shortWebId } from '../../ui/App'
import { Menu, MenuItem, Muted, Popover, Spinner, cn } from '../../ui/kit'
import { isInternal } from '../../core/uri'
import type { Account } from './accounts'
import { accountDialog, Avatar, hostOf, statusText, useAccounts } from './parts'

function Row({ account, active }: { account: Account; active: boolean }) {
  const s = useStore()
  const acc = useAccounts()
  const ready = account.status === 'ready'
  const run = () => {
    if (ready) acc.setActive(account.webId)
    else if (account.status === 'rejected' || account.status === 'locked') { s.setUi({ accountOpen: false }); accountDialog.open({ kind: 'remember', issuer: account.issuer, webId: account.webId }) }
    else if (account.rememberedId) void acc.signIn(account.rememberedId).catch((e) => s.toast('error', String(e)))
  }
  return (
    <button
      type="button" role="menuitemradio" aria-checked={active} data-webid={account.webId} data-status={account.status} title={account.webId}
      class={cn('dk-account-row flex w-full items-center gap-2.5 rounded-lg px-2 py-1.75 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring', active && 'bg-accent-soft')}
      onClick={run}
    >
      <Avatar account={account} />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-base font-medium">{shortWebId(account.webId)}</span>
        <span class="block truncate text-xs text-muted">{ready ? `via ${hostOf(account.issuer)}` : `${statusText(account)} · ${account.status === 'rejected' ? 'log in again' : 'click to log in'}`}</span>
      </span>
      {account.status === 'connecting' ? <Spinner /> : active ? <Check size={15} class="text-accent" /> : !ready ? <TriangleAlert size={14} class="text-warn" /> : null}
    </button>
  )
}

export function AccountMenu() {
  const s = useStore()
  const acc = useAccounts()
  const list = acc.list()
  const active = acc.active()
  if (!list.length) return null
  const close = () => s.setUi({ accountOpen: false })
  const page = tabs.current?.history.current ?? ''
  const external = /^https?:/.test(page) && !isInternal(page)
  const pageAccount = external ? acc.accountFor(page) : null
  const sessionOnly = active && !active.rememberedId
  return (
    <Popover label="Accounts" class="dk-account" icon={<User size={16} />} title="Accounts" onClose={close}>
      <div role="menu" aria-label="Active account">{list.map((a) => <Row key={a.webId} account={a} active={a.webId === active?.webId} />)}</div>
      {list.length > 1 && <Muted class="mt-1.5 px-2 text-xs">Every account answers its own pods. SolidOS acts as the checked one.</Muted>}
      {external && (
        <div class="mt-2 rounded-lg border border-border px-2.5 py-2 text-sm" data-testid="page-account">
          This page is read {pageAccount ? <>as <b class="font-medium">{shortWebId(pageAccount.webId)}</b></> : <b class="font-medium">without a login</b>}.
        </div>
      )}
      <Menu>
        {external && <MenuItem icon={<Waypoints size={15} />} onClick={() => { close(); accountDialog.open({ kind: 'assign', uri: page }) }}>Choose the account for this pod…</MenuItem>}
        {active && <>
          <MenuItem icon={<IdCard size={15} />} onClick={() => { tabs.go(active.webId); close() }}>Open my profile</MenuItem>
          <MenuItem icon={<Copy size={15} />} onClick={() => { navigator.clipboard?.writeText(active.webId); s.toast('info', 'WebID copied') }}>Copy WebID</MenuItem>
        </>}
        {sessionOnly && <MenuItem icon={<KeyRound size={15} />} onClick={() => { close(); accountDialog.open({ kind: 'remember', issuer: active.issuer, webId: active.webId }) }}>Remember this login…</MenuItem>}
        <MenuItem icon={<UserPlus size={15} />} onClick={() => { close(); accountDialog.open({ kind: 'remember' }) }}>Add an account…</MenuItem>
        <MenuItem icon={<LogIn size={15} />} onClick={() => { close(); s.setUi({ loginOpen: true }) }}>Log in on a provider's page…</MenuItem>
        <MenuItem icon={<Settings size={15} />} onClick={() => { close(); openPage('kitchen:accounts') }}>Manage accounts and pods…</MenuItem>
        {active && <MenuItem icon={<LogOut size={15} />} onClick={() => { close(); void logout(active.webId) }}>Log out {shortWebId(active.webId)}</MenuItem>}
      </Menu>
    </Popover>
  )
}
