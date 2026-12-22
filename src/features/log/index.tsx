import { useEffect, useState } from 'preact/hooks'
import { invoke } from '@tauri-apps/api/core'
import { Copy, FolderSearch, RotateCw, ScrollText } from 'lucide-preact'
import { inTauri } from '../../backend'
import { store } from '../../store'
import { Button, ErrorText, Muted, Page, PageTitle, Pre, Segmented } from '../../ui/kit'
import { defineFeature } from '../types'
import { bytesText } from '../files/format'
import { installMirror } from './mirror'

// As early as possible: this module is loaded before the app starts.
if (inTauri) installMirror((lines) => { invoke('log_write', { lines }).catch(() => {}) })

type Which = 'app' | 'app-old' | 'pod'
interface Tail { path: string; size: number; text: string }

function LogPage() {
  const [which, setWhich] = useState<Which>('app')
  const [log, setLog] = useState<Tail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  useEffect(() => {
    let on = true
    if (!inTauri) return setError('The log is only available in the app.')
    invoke<Tail>('log_read', { which }).then((l) => { if (on) { setLog(l); setError(null) } }, (e) => { if (on) setError(String(e)) })
    return () => { on = false }
  }, [which, round])
  // Newest first: that is what one looks for.
  const newest = log?.text.trimEnd().split(/\n(?! {4}\| )/).reverse().join('\n') ?? ''
  return (
    <Page>
      <PageTitle><ScrollText size={20} class="text-accent" />Log</PageTitle>
      <Muted class="mb-3">What the app reported while it ran, newest first. Attach dk.log to a bug report. Passwords, tokens and login headers are taken out before anything is written; addresses of pages stay in.</Muted>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <Segmented<Which> value={which} onChange={setWhich} options={[{ value: 'app', label: 'This run' }, { value: 'app-old', label: 'Previous' }, { value: 'pod', label: 'Local pod' }]} />
        <span class="flex-1" />
        <Button onClick={() => setRound(round + 1)}><RotateCw size={14} />Reload</Button>
        <Button disabled={!newest} onClick={() => navigator.clipboard.writeText(log!.text).then(() => store.toast('success', 'Log copied'), () => store.toast('error', 'The log could not be copied'))}><Copy size={14} />Copy</Button>
        <Button onClick={() => invoke('log_reveal').catch((e) => store.toast('error', String(e)))}><FolderSearch size={14} />Show in Finder</Button>
      </div>
      {error ? <ErrorText>{error}</ErrorText> : log && <>
        <Muted class="mb-1.5 font-mono text-[12px] [overflow-wrap:anywhere]">{log.path} · {bytesText(log.size)}</Muted>
        <div class="dk-log [&_pre]:max-h-[60vh]"><Pre>{newest || 'Nothing here yet.'}</Pre></div>
      </>}
    </Page>
  )
}

export default defineFeature({ id: 'log', title: 'Log', icon: ScrollText, order: 95, page: LogPage })
