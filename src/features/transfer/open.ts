/** For other features: open the page with a filled-in form. Nothing happens before the person has seen what would. */
import { tabs } from '../../tabs'

export type View = 'copy' | 'sync'
export const transferUri = (view: View, source?: string) => `kitchen:transfer?${new URLSearchParams({ view, ...(source ? { source } : {}) })}`

export function readTransfer(uri: string | null | undefined): { view: View; source: string } {
  const q = new URLSearchParams(uri?.split('?').slice(1).join('?') ?? '')
  return { view: q.get('view') === 'sync' ? 'sync' : 'copy', source: q.get('source') ?? '' }
}

export const openCopy = (source: string) => void tabs.open(transferUri('copy', source))
export const openSync = (source: string) => void tabs.open(transferUri('sync', source))
