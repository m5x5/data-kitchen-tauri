/** Notes on this app: Tools → Notes on This App (⌘⇧A), then click something and write what should change. */
import { render, type ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { MapPin } from 'lucide-preact'
import { onUnsent } from 'annotate-widget/unsent'
import { backend, inTauri } from '../../backend'
import { isInternal } from '../../core/uri'
import { store } from '../../store'
import { tabs } from '../../tabs'
import { Button, Dialog, ErrorText, Muted, Section, Switch } from '../../ui/kit'
import { toolsMenuItems } from '../registry'
import { defineFeature } from '../types'
import { isWebTab, noteAddress, standIn, takesNotes, webAddress } from './place'
import { Notes } from './service'

export const notes = new Notes({
  tab: () => tabs.current && { id: tabs.current.id, uri: tabs.current.history.current ?? null, title: tabs.current.title, view: tabs.current.wrap },
  onTabs: (fn) => { const off = tabs.subscribe(fn); return () => void off() },
  open: (address) => {
    const at = tabs.tabs.findIndex((t) => noteAddress(t.history.current) === address)
    if (at < 0) isInternal(address) ? tabs.open(address) : askToOpen(address)
    else if (at !== tabs.active) tabs.select(at)
  },
  openLink: askToOpen,
})

/** A dialog of its own in the overlay; one at a time per id. */
function ask(id: string, title: string, body: (close: () => void) => ComponentChildren) {
  const overlay = document.getElementById('dk-overlay')!
  if (overlay.querySelector(`#${id}`)) return
  const host = document.createElement('div')
  const close = () => { render(null, host); host.remove() }
  overlay.append(host)
  render(<Dialog id={id} title={title} icon={<MapPin size={16} />} onClose={close}>{body(close)}</Dialog>, host)
}

/** Web pages are native views above this page: nothing can be drawn on them. */
const explainWebTab = () => ask('dk-notes-web', 'No notes on web pages', (close) => (
  <>
    <Muted class="text-base">Web pages are shown in a view of their own, which notes cannot reach. Notes work in all other tabs.</Muted>
    <div class="mt-4 flex justify-end"><Button variant="primary" onClick={close}>OK</Button></div>
  </>
))

/** Addresses in notes come from the pod: the whole host is shown before anything is loaded. */
function askToOpen(address: string) {
  const url = webAddress(address)
  if (!url) return
  ask('dk-notes-open', 'Open this address from a note?', (close) => (
    <>
      <p class="text-base">Server: <b class="font-mono [overflow-wrap:anywhere]">{url.host}</b></p>
      <Muted class="mt-1 text-sm [overflow-wrap:anywhere]">{url.href}</Muted>
      <div class="mt-4 flex justify-end gap-2">
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" onClick={() => { close(); tabs.open(url.href) }}>Open</Button>
      </div>
    </>
  ))
}

function run() {
  if (!notes.available) return void store.toast('info', 'Notes are not available: the pod inbox on this Mac does not answer.')
  if (isWebTab(tabs.current?.history.current)) return explainWebTab()
  notes.toggle()
}

function NotesSettings() {
  const [, update] = useState(0)
  const [asking, setAsking] = useState<'off' | 'all' | 'old'>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const changed = () => update((n) => n + 1)
    const stops = [notes.subscribe(changed), onUnsent(changed)]
    return () => stops.forEach((stop) => stop())
  }, [])
  if (!notes.possible) return null
  const { total, old } = notes.unsent
  const turn = (on: boolean) => {
    if (on || !notes.unsaved) return void notes.turn(on)
    setAsking('off')
  }
  const confirmed = () => {
    if (asking === 'off') void notes.turn(false)
    else if (asking) notes.deleteUnsent(asking)
    setAsking(undefined)
  }
  const them = (n: number) => (n === 1 ? '1 unsent note' : `${n} unsent notes`)
  return (
    <Section title="Notes" icon={<MapPin size={16} />} id="notes">
      {/* The key puts the switch back while the question is open. */}
      <Switch key={asking} label="Notes on this app" checked={notes.on} onChange={turn} />
      <Muted class="text-base">
        Choose Tools → Notes on This App (⌘⇧A) and click something to write a note about it. Notes are stored on your pod, including the text of the marked element. Before you save, the editor lists everything that goes with the note.
      </Muted>
      {notes.on && !notes.available && <Muted class="mt-2 text-base">The pod inbox on this Mac does not answer right now, so the notes are hidden.</Muted>}
      {total > 0 && !asking && (
        <div class="mt-3 flex flex-col gap-2 text-base">
          <p>{them(total)} {total === 1 ? 'is' : 'are'} kept in this app until the pod inbox takes {total === 1 ? 'it' : 'them'}.{old > 0 && ` ${old === total ? (old === 1 ? 'It is' : 'All are') : `${old} of them ${old === 1 ? 'is' : 'are'}`} older than 30 days.`}</p>
          <div class="flex flex-wrap gap-2">
            <Button onClick={() => void notes.sendUnsent().then((ok) => setFailed(!ok))}>Send now</Button>
            {old > 0 && old < total && <Button onClick={() => setAsking('old')}>Delete old ones</Button>}
            <Button onClick={() => setAsking('all')}>Delete unsent notes</Button>
          </div>
          {failed && <ErrorText>The pod inbox does not answer. The notes stay here.</ErrorText>}
        </div>
      )}
      {asking && (
        <div role="alertdialog" aria-label="Notes" class="mt-3 flex flex-col gap-2 text-base">
          <p>{asking === 'off' ? 'You are writing a note. Switching off discards it.' : `${them(asking === 'old' ? old : total)} will be deleted for good.`}</p>
          <div class="flex gap-2">
            <Button onClick={() => setAsking(undefined)}>{asking === 'off' ? 'Keep writing' : 'Keep'}</Button>
            <Button variant="danger" onClick={confirmed}>{asking === 'off' ? 'Discard and switch off' : 'Delete'}</Button>
          </div>
        </div>
      )}
    </Section>
  )
}

/** The menu entry is there only while notes work. */
function keepMenu() {
  let shown: boolean | undefined
  const sync = () => {
    if (shown === notes.available) return
    shown = notes.available
    if (inTauri) backend.setFeatureMenu(toolsMenuItems().filter((i) => shown || i.id !== 'notes')).catch((e) => console.error('Tools menu', e))
  }
  sync()
  notes.subscribe(sync)
}

/** The visible page has an id, so a note's path to an element does not depend on the order of the tabs. */
function markPage() {
  const mark = () => { for (const t of tabs.tabs) { if (t === tabs.current) t.page.id = 'dk-page'; else t.page.removeAttribute('id') } }
  mark()
  tabs.subscribe(mark)
}

export default defineFeature({
  id: 'notes',
  title: 'Notes on This App',
  icon: MapPin,
  menu: { accelerator: 'CmdOrCtrl+Shift+A', run },
  settings: NotesSettings,
  order: 95,
  init: async () => {
    markPage()
    keepMenu()
    // A test starts the notes itself, with the address of its stand-in.
    if (store.info?.e2e) return void Object.assign(window, { dkTestNotes: { notes, run, start: (address: string) => notes.start(standIn(address)) } })
    if (takesNotes({ tauri: inTauri, e2e: !!store.info?.e2e, origin: location.origin })) await notes.start()
  },
})
