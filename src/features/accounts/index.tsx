import { Users } from 'lucide-preact'
import { tabs } from '../../tabs'
import { Page, PageTitle } from '../../ui/kit'
import { defineFeature } from '../types'
import { accounts } from './accounts'
import { AccountsSettings } from './AccountsSettings'

function AccountsPage() {
  return <Page><PageTitle>Accounts</PageTitle><AccountsSettings /></Page>
}

/** Who a tab's page was last read as; when that changes, the page is read again. */
const readAs = new WeakMap<object, string>()

function refreshTab(): void {
  const t = tabs.current
  const uri = t?.history.current
  if (!t || !uri || !/^https?:/.test(uri)) return
  const key = `${uri.split('#')[0]} ${accounts.accountFor(uri)?.webId ?? ''}`
  const before = readAs.get(t)
  readAs.set(t, key)
  if (before && before !== key && before.split(' ')[0] === key.split(' ')[0]) tabs.reload()
}

export default defineFeature({
  id: 'accounts',
  title: 'Accounts',
  icon: Users,
  page: AccountsPage,
  menu: { label: 'Accounts and Pods…' },
  order: 90,
  init: () => {
    accounts.subscribe(refreshTab)
    tabs.subscribe(refreshTab)
    window.addEventListener('online', () => void accounts.retryUnreachable())
    setInterval(() => void accounts.retryUnreachable(), 60_000)
  },
})
