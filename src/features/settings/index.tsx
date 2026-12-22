import { useState } from 'preact/hooks'
import { Puzzle, RotateCcw, Settings } from 'lucide-preact'
import { useStore } from '../../store'
import { tabs } from '../../tabs'
import { DEFAULT_PANE_URLS, DEFAULT_TRUSTED_ISSUERS, type Appearance } from '../../core/config'
import { checkEachLine, checkHome, checkPort, checkWebAddress, lines, optional } from '../../core/check'
import { backend } from '../../backend'
import { podAction } from '../../ui/PodPanel'
import { paneReport } from '../../runtimePanes'
import { Button, Code, Dot, Field, Input, Muted, Page, PageTitle, Section, Segmented, Switch, Textarea } from '../../ui/kit'
import { defineFeature } from '../types'
import { features } from '../registry'
import { AccountsSettings } from '../accounts/AccountsSettings'

const val = (e: Event) => (e.target as HTMLInputElement).value

function SettingsPage() {
  const s = useStore()
  const c = s.config
  const [owner, setOwner] = useState(c.pod.ownerWebId)
  const report = paneReport()
  const setAppearance = (a: Appearance) => { s.setConfig({ appearance: a }); backend.setAppearance(a) }
  return (
    <Page>
      <PageTitle>Settings</PageTitle>
      <Section title="General">
        <Field label="Home page" hint="Shown by the Home button and “~”."><Input mono value={c.home} check={checkHome} onSave={(home) => s.setConfig({ home })} /></Field>
        <Field label="Remote base for “/” shortcuts" hint="“/profile/card#me” expands to this address plus profile/card#me."><Input mono value={c.remoteBase} check={optional(checkWebAddress)} onSave={(remoteBase) => s.setConfig({ remoteBase })} /></Field>
        <Field label="Local base for “./” shortcuts" hint="Leave empty to use the embedded local pod."><Input mono placeholder={s.pod?.podUrl ?? ''} value={c.localBaseOverride} check={optional(checkWebAddress)} onSave={(localBaseOverride) => s.setConfig({ localBaseOverride })} /></Field>
        <Field label="Appearance">
          <Segmented<Appearance> value={c.appearance} onChange={setAppearance} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
        </Field>
        <Field label="When the app starts, show">
          <Segmented<'tabs' | 'last' | 'home'> value={c.restoreTabs ? 'tabs' : c.reopenLast ? 'last' : 'home'} onChange={(v) => s.setConfig({ restoreTabs: v === 'tabs', reopenLast: v !== 'home' })} options={[{ value: 'tabs', label: 'My open tabs' }, { value: 'last', label: 'The last visited page' }, { value: 'home', label: 'The home page' }]} />
        </Field>
        <Switch label="Load data from servers without CORS through the app (GET only, no credentials)" checked={c.corsFallback} onChange={(v) => s.setConfig({ corsFallback: v })} />
      </Section>

      <Section title="Local pod" id="pod">
        <Muted>An embedded Solid server (sparq) on {s.pod?.baseUrl ?? '127.0.0.1'}, with its data in <Code>{s.pod?.dataDir}</Code>. It is the “./” of the address bar. Writing needs a login as its owner at a trusted issuer.</Muted>
        <div class="mt-2.5 mb-1 flex flex-wrap items-center gap-2">
          <Dot state={s.pod?.state ?? 'stopped'} /> <b class="font-semibold">{s.pod?.state}</b>
          <Button onClick={() => podAction(backend.podStart)} disabled={s.pod?.state === 'running'}>Start</Button>
          <Button onClick={() => podAction(backend.podStop)} disabled={s.pod?.state !== 'running'}>Stop</Button>
          <Button onClick={() => podAction(backend.podRestart)}>Restart</Button>
        </div>
        <Switch label="Start the local pod with the app" checked={c.pod.autostart} onChange={(v) => s.setConfig((x) => ({ ...x, pod: { ...x.pod, autostart: v } }))} />
        <Field label="Owner WebID" hint="Must be https. Changing it rewrites the pod's access rules and restarts the pod.">
          <div class="flex items-center gap-2">
            <Input mono class="flex-1" value={owner} onInput={(e) => setOwner(val(e))} />
            <Button disabled={owner.trim() === s.pod?.ownerWebId} onClick={async () => {
              await podAction(() => backend.podSetOwner(owner.trim()))
              s.setConfig((x) => ({ ...x, pod: { ...x.pod, ownerWebId: owner.trim() } }))
            }}>Apply</Button>
            {s.auth.webId && <Button variant="ghost" onClick={() => setOwner(s.auth.webId!)}>Use my WebID</Button>}
          </div>
        </Field>
        <Field label="Trusted identity providers (one per line)" hint="Only tokens from these issuers are accepted. Applied at the next pod restart.">
          <Textarea rows={3} value={c.pod.trustedIssuers.join('\n')} check={checkEachLine} onSave={(t) => s.setConfig((x) => ({ ...x, pod: { ...x.pod, trustedIssuers: lines(t) } }))} />
        </Field>
        <Field label="Preferred port" hint="The pod keeps its port across restarts; stored addresses are rewritten if it ever has to move.">
          <Input class="w-30" type="number" min={1025} max={65535} value={c.pod.preferredPort} check={checkPort} onSave={(port) => s.setConfig((x) => ({ ...x, pod: { ...x.pod, preferredPort: Number(port) } }))} />
        </Field>
        <Button variant="ghost" onClick={() => { s.setConfig((x) => ({ ...x, pod: { ...x.pod, trustedIssuers: [...DEFAULT_TRUSTED_ISSUERS] } })) }}><RotateCcw size={14} />Default issuers</Button>
      </Section>

      <AccountsSettings />

      <Section title="Runtime panes" icon={<Puzzle size={16} />} id="panes">
        <Muted>Extra SolidOS panes loaded as JavaScript modules from the addresses below, like the pane loader of your pod's databrowser. <b>They run with your login</b>, so only list code you trust. Off by default.</Muted>
        <Switch id="dk-panes-enabled" label="Load these panes" checked={c.panes.enabled} onChange={(v) => { s.setConfig((x) => ({ ...x, panes: { ...x.panes, enabled: v } })); if (v) s.toast('info', 'Panes load now; they apply to the pages you open next.') }} />
        <Field label={`Pane bundles (${c.panes.urls.length}, in priority order)`}>
          <Textarea rows={8} value={c.panes.urls.join('\n')} check={checkEachLine} onSave={(t) => s.setConfig((x) => ({ ...x, panes: { ...x.panes, urls: lines(t) } }))} />
        </Field>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => { s.setConfig((x) => ({ ...x, panes: { ...x.panes, urls: [...DEFAULT_PANE_URLS] } })) }}><RotateCcw size={14} />Default list</Button>
          {report && <span class="text-muted">Loaded {report.loaded.length}, failed {report.failed.length}{report.pending ? `, loading ${report.pending}…` : ''}</span>}
        </div>
        {report?.failed.length ? (
          <details class="mt-2 text-base">
            <summary class="my-2">Failed panes</summary>
            <ul class="divide-y divide-border">{report.failed.map((f) => <li key={f.url} class="py-1"><Code>{f.url}</Code> <span class="text-bad">{f.error}</span></li>)}</ul>
          </details>
        ) : null}
      </Section>

      {features().map((f) => f.settings && <f.settings key={f.id} />)}

      <Section title="Bookmarks">
        <Button onClick={() => tabs.go('kitchen:bookmarks')}>Edit bookmarks…</Button>
      </Section>
      <Muted class="text-base">Settings are saved automatically in <Code>{s.info?.configDir}/config.json</Code>.</Muted>
    </Page>
  )
}

export default defineFeature({ id: 'settings', title: 'Settings', icon: Settings, page: SettingsPage, builtin: true })
