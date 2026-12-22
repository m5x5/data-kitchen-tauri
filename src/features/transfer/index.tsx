import { useState } from 'preact/hooks'
import { ArrowLeftRight } from 'lucide-preact'
import { Page, PageTitle, Segmented } from '../../ui/kit'
import { defineFeature, type PageProps } from '../types'
import { startSyncing } from './app'
import { CopyView } from './CopyView'
import { readTransfer, type View } from './open'
import { SyncView } from './SyncView'

function TransferPage({ tab }: PageProps) {
  const uri = tab.history.current
  return <Page class="max-w-180"><Views key={uri} uri={uri} /></Page>
}

function Views({ uri }: { uri: string | null }) {
  const { view: first, source } = readTransfer(uri)
  const [view, setView] = useState<View>(first)
  return (
    <>
      <PageTitle><ArrowLeftRight size={24} class="text-accent" />Copy and sync</PageTitle>
      <div class="mt-3 mb-4"><Segmented<View> value={view} onChange={setView} options={[{ value: 'copy', label: 'Copy or move' }, { value: 'sync', label: 'Synced folders' }]} /></div>
      <div hidden={view !== 'copy'}><CopyView initial={first === 'copy' ? source : ''} /></div>
      {view === 'sync' && <SyncView initial={first === 'sync' ? source : ''} />}
    </>
  )
}

export default defineFeature({
  id: 'transfer',
  title: 'Copy and sync',
  icon: ArrowLeftRight,
  order: 22,
  page: TransferPage,
  menu: { label: 'Copy and Sync Pods' },
  init: startSyncing,
})
