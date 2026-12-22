import { useEffect, useState } from 'preact/hooks'
import { Info } from 'lucide-preact'
import { useStore } from '../../store'
import { Button, H2, Page, PageTitle, Pre } from '../../ui/kit'
import { defineFeature } from '../types'
import { go } from '../shared'
import mediaLicense from '../music/data/LICENSE?raw'

function AboutPage() {
  const s = useStore()
  const [mash, setMash] = useState<string>('')
  useEffect(() => {
    try { setMash(JSON.stringify((window as any).mashlib?.versionInfo?.npmInfo ?? {}, null, 1).replace(/[{}"]/g, '').trim()) } catch { /* ignore */ }
  }, [])
  return (
    <Page class="[&_p]:mb-2.5">
      <PageTitle><Info size={20} />About Data Kitchen</PageTitle>
      <p>Version {s.info?.version} · Tauri {s.info?.tauriVersion} · {s.info?.os}</p>
      <p>A modern port of <a href="https://github.com/jeff-zucker/data-kitchen">jeff-zucker/data-kitchen</a> (Electron) by Jeff Zucker and Tim Berners-Lee, rebuilt on Tauri: the system WebKit instead of a bundled Chromium, Solid-OIDC login, and an embedded sparq pod instead of local files.</p>
      <H2>Components</H2>
      <Pre>{mash}</Pre>
      <p>The libraries of the News, Music, Movies, Spoken word, Images, Calendar and Web search pages, and parts of the code that reads them, come from Data Kitchen, open-media-player and sol-components (MIT). Articles are extracted with Readability and cleaned with DOMPurify (both Apache-2.0); music tags are read with lofty (MIT or Apache-2.0).</p>
      <details class="mb-2.5 text-sm"><summary class="text-muted">Licence text of the libraries</summary><Pre>{mediaLicense}</Pre></details>
      <dl class="my-2.5 grid grid-cols-[110px_1fr] gap-x-2.5 gap-y-1.5 text-sm [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted">
        <dt>Window origin</dt><dd>{s.info?.appOrigin}</dd>
        <dt>Settings</dt><dd>{s.info?.configDir}</dd>
        <dt>Data</dt><dd>{s.info?.dataDir}</dd>
        <dt>Logs</dt><dd>{s.info?.logDir} <Button size="sm" onClick={go('kitchen:log')}>Open the log</Button></dd>
      </dl>
    </Page>
  )
}

export default defineFeature({ id: 'about', title: 'About', icon: Info, page: AboutPage, builtin: true })
