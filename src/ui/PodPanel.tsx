import { useEffect, useState } from 'preact/hooks'
import { Play, Square, RotateCw, FolderOpen, CircleAlert, Wifi, WifiOff } from 'lucide-preact'
import { backend, type PodStatus } from '../backend'
import { store, useStore } from '../store'
import { tabs } from '../tabs'
import { shortWebId } from './App'
import { Badge, Button, Dot, ErrorText, LinkButton, Muted, Pill, Popover, Pre } from './kit'

const LABEL: Record<PodStatus['state'], string> = {
  running: 'Running', starting: 'Starting…', stopping: 'Stopping…', stopped: 'Stopped', failed: 'Failed', unavailable: 'Unavailable',
}

export function PodDot() {
  const s = useStore()
  const st = s.pod?.state ?? 'stopped'
  return (
    <Pill class="dk-pod-btn" onClick={() => s.setUi({ podPanelOpen: !s.ui.podPanelOpen, accountOpen: false })} title={`Local pod: ${LABEL[st]}${s.pod?.podUrl ? ' – ' + s.pod.podUrl : ''}`} aria-label="Local pod status">
      <Dot state={st} />
      <span>Local pod</span>
    </Pill>
  )
}

export async function podAction(fn: () => Promise<PodStatus>) {
  try {
    store.setPod(await fn())
    if (store.pod?.state === 'failed') store.toast('error', store.pod.error ?? 'The local pod failed to start')
  } catch (e) {
    store.toast('error', String(e))
  }
}

export function checkIssuers() {
  for (const i of store.pod?.trustedIssuers ?? []) {
    backend.issuerReachable(i).then((ok) => {
      store.issuerReachable = { ...store.issuerReachable, [i]: ok }
      store.emit()
    })
  }
}

export function PodPanel() {
  const s = useStore()
  const p = s.pod
  const [log, setLog] = useState<string | null>(null)
  useEffect(() => { checkIssuers() }, [p?.trustedIssuers.join(',')])
  if (!p) return null
  const isOwner = !!s.auth.webId && s.auth.webId === p.ownerWebId
  const kv = 'grid grid-cols-[110px_1fr] gap-x-2.5 gap-y-1.5 my-2.5 text-sm [&_dt]:text-muted [&_dd]:[overflow-wrap:anywhere]'
  return (
    <Popover label="Local pod" class="dk-pod-panel" icon={<Dot state={p.state} />} title={`Local pod · ${LABEL[p.state]}`} onClose={() => s.setUi({ podPanelOpen: false })}>
      {p.podUrl && p.state === 'running' && (
        <LinkButton onClick={() => { tabs.go('./'); s.setUi({ podPanelOpen: false }) }}>{p.podUrl}</LinkButton>
      )}
      {p.error && <ErrorText><CircleAlert size={14} />{p.error}</ErrorText>}
      {p.portChangedFrom && <Muted>Port {p.portChangedFrom} was taken; the pod moved to {p.port} and its stored addresses were updated.</Muted>}
      <dl class={kv}>
        <dt>Owner</dt><dd title={p.ownerWebId}>{shortWebId(p.ownerWebId)} {isOwner ? <Badge tone="ok">you</Badge> : null}</dd>
        <dt>Access</dt>
        <dd>{isOwner ? 'Read and write (logged in as owner)' : s.auth.webId ? 'Public parts only (different WebID)' : 'Read-only: log in as the owner to write'}</dd>
        <dt>Trusted issuers</dt>
        <dd>
          {p.trustedIssuers.map((i) => (
            <div key={i} class="flex items-center gap-1.5">
              {s.issuerReachable[i] === undefined ? <span class="text-muted">…</span> : s.issuerReachable[i] ? <Wifi size={13} class="text-ok" /> : <WifiOff size={13} class="text-bad" />}
              <span title={i}>{new URL(i).host}</span>
            </div>
          ))}
          <div class="mt-1 text-xs text-muted">The pod checks each login token with its issuer, so the issuer must be reachable when you log in. Public data works offline.</div>
        </dd>
        {p.readyMs != null && <><dt>Start-up</dt><dd>{p.readyMs} ms (pid {p.pid})</dd></>}
        {p.mirrorFailures > 0 && <><dt>Disk</dt><dd class="text-bad">{p.mirrorFailures} write(s) not saved to disk: {p.lastMirrorFailure}</dd></>}
      </dl>
      <div class="mt-2.5 mb-1 flex flex-wrap items-center gap-2">
        {p.state === 'running' ? (
          <>
            <Button onClick={() => podAction(backend.podRestart)}><RotateCw size={14} />Restart</Button>
            <Button onClick={() => podAction(backend.podStop)}><Square size={14} />Stop</Button>
          </>
        ) : (
          <Button variant="primary" disabled={p.state === 'starting' || p.state === 'unavailable'} onClick={() => podAction(backend.podStart)}><Play size={14} />Start</Button>
        )}
        <Button variant="ghost" onClick={async () => setLog(log == null ? await backend.podLogTail(80) : null)}>{log == null ? 'Show log' : 'Hide log'}</Button>
        <Button variant="ghost" size="icon" aria-label="Show the pod's folder in Finder" title={`Show in Finder: ${p.dataDir}`} onClick={() => backend.podRevealFolder().catch((e) => store.toast('error', `Could not show the folder: ${e}`))}><FolderOpen size={14} /></Button>
      </div>
      {s.auth.webId && !isOwner && s.auth.webId.startsWith('https://') && (
        <div class="mt-2.5 border-t border-border pt-2.5 text-sm">
          <p class="mb-2">Make <b>{shortWebId(s.auth.webId)}</b> the owner of this local pod? Its access rules are rewritten and the pod restarts.</p>
          <Button onClick={async () => {
            if (!confirm(`Make ${s.auth.webId} the owner of the local pod?`)) return
            await podAction(() => backend.podSetOwner(s.auth.webId!))
            store.setConfig((c) => ({ ...c, pod: { ...c.pod, ownerWebId: s.auth.webId! } }))
          }}>Use my WebID</Button>
        </div>
      )}
      {log != null && <Pre>{log || '(empty)'}</Pre>}
    </Popover>
  )
}
