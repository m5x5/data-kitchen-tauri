/** Copy a file or folder to another pod: choose, look at what will happen, copy, and maybe remove the originals. */
import { useEffect, useReducer, useRef, useState } from 'preact/hooks'
import { CircleAlert, CircleCheck } from 'lucide-preact'
import { store } from '../../store'
import { tabs } from '../../tabs'
import { Button, Field, Input, Muted, Segmented, Switch } from '../../ui/kit'
import { forget } from '../files/format'
import { shortId } from '../files/sessions'
import { whoText } from './access'
import { loginAt, ownPods, pairs } from './app'
import { UnsafeServer } from './checks'
import { copyAddress, copyProblem, previewCopy, removeOriginals, runCopy, Stopped, type CopyJob, type CopyPreview, type CopyResult, type Progress, type RemoveResult } from './copy'
import { parentOf, plural } from './login'
import { Actions, ActsAs, Address, Confirm, expand, Fact, Facts, Failure, FolderField, LogInFirst, message, Note, Offline, Paths, sizeText, tryExpand, useApp, value, Working } from './parts'

type State =
  | { step: 'form'; error?: string }
  | { step: 'working'; doing: 'check' | 'copy' | 'remove'; progress: Progress | null; stopping: boolean }
  | { step: 'preview'; preview: CopyPreview }
  | { step: 'copied'; job: CopyJob; result: CopyResult }
  | { step: 'stopped'; job: CopyJob; text: string }
  | { step: 'removed'; job: CopyJob; result: RemoveResult }

const DOING = { check: 'Looking at both pods', copy: 'Copying', remove: 'Removing the originals' }

export function CopyView({ initial }: { initial: string }) {
  useApp()
  // Whether originals can be removed depends on what is synced.
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => { const off = pairs.subscribe(() => redraw(0)); void pairs.load().catch(() => {}); return off }, [])
  const [source, setSource] = useState(initial)
  const [into, setInto] = useState('')
  const [conflicts, setConflicts] = useState<CopyJob['conflicts']>('skip')
  const [state, setState] = useState<State>({ step: 'form' })
  const [understood, setUnderstood] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const checking = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  // Only looking stops with the page. A copy goes on, and a message says how it ended.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; checking.current?.abort() } }, [])

  const work = async <T,>(what: 'check' | 'copy' | 'remove', job: (o: { signal: AbortSignal; onProgress: (p: Progress) => void }) => Promise<T>, then: (r: T) => State, failed: (e: unknown) => State, said: (s: State) => string) => {
    const own = new AbortController()
    abort.current = own
    if (what === 'check') checking.current = own
    setState({ step: 'working', doing: what, progress: null, stopping: false })
    let shown = 0
    let next: State
    try {
      next = then(await job({
        signal: own.signal,
        onProgress: (progress) => {
          if (Date.now() - shown < 80 || !mounted.current) return
          shown = Date.now()
          setState({ step: 'working', doing: what, progress, stopping: own.signal.aborted })
        },
      }))
    } catch (e) {
      next = failed(e)
    }
    if (mounted.current) setState(next)
    else if (what !== 'check') store.toast('info', said(next), 10_000)
  }

  const check = async () => {
    let job: CopyJob
    try {
      const s = expand(source)
      const t = expand(into)
      if (!t.endsWith('/')) throw new Error('The target must be a folder. Folder addresses end in "/".')
      const problem = copyProblem(s, t)
      if (problem) throw new Error(problem)
      const from = loginAt(s)
      const to = loginAt(t)
      if (!from || !to) throw new Error(`Log in to the pod ${from ? 'you copy to' : 'you copy from'} first.`)
      if (conflicts === 'overwrite' && pairs.checks.safe(t) === false) throw new Error(`${new UnsafeServer(t).message} Choose Skip.`)
      job = { source: s, from, into: t, to, conflicts }
    } catch (e) {
      return setState({ step: 'form', error: message(e) })
    }
    setUnderstood(false)
    await work('check', (o) => previewCopy(job, o), (preview) => ({ step: 'preview', preview }), (e) => ({ step: 'form', error: message(e) }), () => '')
  }

  const copy = (preview: CopyPreview) => work('copy', (o) => runCopy(preview, { ...o, checks: pairs.checks }).finally(() => forget([preview.address, preview.job.into])),
    (result) => ({ step: 'copied', job: preview.job, result }),
    (e) => ({ step: 'stopped', job: preview.job, text: e instanceof Stopped ? `${e.message} So the copy was stopped.` : message(e) }),
    (s) => (s.step === 'copied' ? `${plural(s.result.copied, 'file')} copied${s.result.problems.length ? `, ${s.result.problems.length} not copied` : ''}.` : 'The copy stopped before it was complete.'))

  const remove = (job: CopyJob) => work('remove', (o) => removeOriginals(job, { ...o, pairs }).finally(() => forget([job.source, parentOf(job.source)])),
    (result) => ({ step: 'removed', job, result }),
    (e) => ({ step: 'stopped', job, text: `${message(e)} Originals that were not removed yet are still there.` }),
    (s) => (s.step === 'removed' ? `${plural(s.result.removed.length, 'original')} removed, ${s.result.stayed.length} stayed.` : 'Removing the originals stopped.'))

  if (state.step === 'working') {
    const p = state.progress
    return <Working text={p?.step === 'looking' && state.doing !== 'check' ? 'Comparing with the target' : DOING[state.doing]} done={p?.done ?? 0} total={p?.total ?? 0} path={p?.path} stopping={state.stopping} onCancel={() => { abort.current?.abort(); setState({ ...state, stopping: true }) }} />
  }
  if (state.step === 'preview') return <Preview p={state.preview} understood={understood} onUnderstood={setUnderstood} onBack={() => setState({ step: 'form' })} onStart={() => void copy(state.preview)} />
  if (state.step === 'stopped') {
    return (
      <div class="dk-transfer-stopped my-4">
        <Failure>{state.text}</Failure>
        <Muted class="mt-2">What was copied so far is complete and stays. Check again to go on: files that are already the same are left alone.</Muted>
        <Actions><Button variant="primary" onClick={() => void check()}>Check again</Button><Button onClick={() => setState({ step: 'form' })}>Change the target</Button></Actions>
      </div>
    )
  }
  if (state.step === 'copied') {
    const { job, result: r } = state
    const address = copyAddress(job.source, job.into)
    const originals = r.complete && r.copied + r.same > 0
    const synced = originals ? pairs.syncOf(job.source) : null
    const unsafe = originals && pairs.checks.safe(job.source) === false
    return (
      <div class="dk-transfer-result my-4" data-complete={r.complete}>
        <h2 class="flex items-center gap-2 text-[15px] font-semibold" aria-live="polite">
          {r.complete ? <CircleCheck size={18} class="text-ok" /> : <CircleAlert size={18} class="text-bad" />}
          {r.copied ? `${plural(r.copied, 'file')} copied` : 'Nothing had to be copied'}{r.problems.length ? `, ${r.problems.length} not` : ''}
        </h2>
        <p class="mt-1"><Address url={address} /></p>
        <Muted class="mt-1">{[r.copied > 0 && 'Every copy was read back and compared.', r.same > 0 && `${plural(r.same, 'file')} already the same.`].filter(Boolean).join(' ')}</Muted>
        <Paths open tone="bad" title={`Not copied: ${r.problems.length}`} items={r.problems.map((x) => ({ path: x.path, note: x.reason }))} />
        <Paths open title={`Other versions kept in the target: ${r.kept.length}`} items={r.kept} />
        <Paths title={`Access rules kept as they were in the target: ${r.rulesKept.length}`} items={r.rulesKept} />
        <Actions>
          <Button variant="primary" onClick={() => tabs.open(address)}>Open the copy</Button>
          {originals && r.strongVersions && r.apart && !synced && !unsafe && <Button class="dk-transfer-remove" onClick={() => setConfirming(true)}>Remove the originals…</Button>}
          {!r.complete && <Button onClick={() => void check()}>Check again</Button>}
          <Button variant="ghost" onClick={() => setState({ step: 'form' })}>Copy something else</Button>
        </Actions>
        {!r.complete && <Muted class="mt-3 text-sm">The originals can be removed here once everything has been copied.</Muted>}
        {originals && !r.strongVersions && <Muted class="mt-3 text-sm">The originals cannot be removed here: their server does not say reliably whether a file has changed, so an edit made at the last moment could be lost.</Muted>}
        {originals && r.strongVersions && !r.apart && <Muted class="mt-3 text-sm">The originals cannot be removed here: the check file could not be created in the target, or not looked for in the source, so it is not certain that both addresses are different folders.</Muted>}
        {synced && <Muted class="dk-transfer-synced mt-3 text-sm">The originals cannot be removed here, because <Address url={synced.a.url} /> is kept in sync with <Address url={synced.b.url} />. The sync would delete them on the other side, too. To move them, stop that sync first.</Muted>}
        {unsafe && !synced && <Muted class="mt-3 text-sm">The originals cannot be removed here. {new UnsafeServer(job.source).message}</Muted>}
        {confirming && (
          <Confirm id="dk-transfer-confirm" danger title="Remove the originals?" yes="Remove the originals" onNo={() => setConfirming(false)} onYes={() => { setConfirming(false); void remove(job) }}>
            <p>Files are deleted from <Address url={job.source} /> after each one has been compared with its copy again.</p>
            <p class="mt-2">What changed since, or has another version in the target, stays.{job.source.endsWith('/') && ' The empty folder stays, too.'} There is no undo.</p>
            <p class="mt-2">Before that, empty check files are created for a moment in the target, in the source{pairs.list.length > 0 && ' and in your synced folders'}. They show whether two addresses are the same folder, and whether the server protects files that were just changed.</p>
            <p class="mt-2">Only syncs set up in this app are known here. If this folder is synced from another device or app, that sync will delete the copies on its other side, too.</p>
          </Confirm>
        )}
      </div>
    )
  }
  if (state.step === 'removed') {
    const { result: r, job } = state
    return (
      <div class="dk-transfer-removed my-4">
        <h2 class="flex items-center gap-2 text-[15px] font-semibold" aria-live="polite">
          {r.stayed.length ? <CircleAlert size={18} class="text-warn" /> : <CircleCheck size={18} class="text-ok" />}
          {r.removed.length ? `${plural(r.removed.length, 'original')} removed` : 'Nothing was removed'}
        </h2>
        <Paths open title={`Still in the source: ${r.stayed.length}`} items={r.stayed.map((x) => ({ path: x.path, note: x.reason }))} />
        <Actions>
          <Button variant="primary" onClick={() => tabs.open(copyAddress(job.source, job.into))}>Open the copy</Button>
          <Button variant="ghost" onClick={() => setState({ step: 'form' })}>Copy something else</Button>
        </Actions>
      </div>
    )
  }

  const from = tryExpand(source)
  const target = tryExpand(into)
  if (!ownPods().length) return <LogInFirst>Copying to another pod needs a login there and in the pod you copy from. You are not logged in to any pod.</LogInFirst>
  return (
    <form class="max-w-160" onSubmit={(e) => { e.preventDefault(); void check() }}>
      <Muted>Copies keep their links and access rules. To move something, copy it and then remove the originals.</Muted>
      <Offline urls={[from ?? '', target ?? '']} />
      <Field label="Copy">
        <Input id="dk-transfer-source" mono value={source} placeholder="./notes/" onInput={(e) => setSource(value(e))} />
        <ActsAs url={from} />
      </Field>
      <FolderField id="dk-transfer-into" title="Into the folder" folder={into} onChange={setInto} avoid={from} />
      {from && target?.endsWith('/') && <p class="my-3 text-base">The copy will be <Address url={copyAddress(from, target)} /></p>}
      <Field label="If a file is already there" hint={conflicts === 'skip' ? 'It stays as it is, with its access rules.' : 'It is replaced, and so are its access rules. Your profile card is never replaced.'}>
        <Segmented value={conflicts} onChange={setConflicts} options={[{ value: 'skip', label: 'Skip' }, { value: 'overwrite', label: 'Replace' }]} />
      </Field>
      {state.error && <Failure>{state.error}</Failure>}
      <Actions><Button type="submit" variant="primary" class="dk-transfer-check" disabled={!from || !target}>Check what will be copied</Button></Actions>
      <Muted class="mt-2 text-sm">Checking changes nothing.</Muted>
    </form>
  )
}

function Preview({ p, understood, onUnderstood, onBack, onStart }: { p: CopyPreview; understood: boolean; onUnderstood: (v: boolean) => void; onBack: () => void; onStart: () => void }) {
  const n = p.add.length + p.replace.length
  const who = [...new Set(p.wider.map((w) => w.who))].join(' and ')
  const size = sizeText(p.sizes)
  const { job } = p
  return (
    <div class="dk-transfer-preview my-4 max-w-160">
      <Facts>
        <Fact name="From"><Address url={job.source} /></Fact>
        <Fact name="To" id="to"><Address url={p.address} />{!p.exists && <span class="text-muted"> (new)</span>}</Fact>
        <Fact name="New" id="add">{p.add.length ? plural(p.add.length, 'file') : 'nothing'}{size && <span class="text-muted">, {size} in the source</span>}</Fact>
        {p.replace.length > 0 && <Fact name="Replaced" id="replace"><span class="font-medium">{plural(p.replace.length, 'file')}</span></Fact>}
        {(p.same.length > 0 || p.kept.length > 0) && <Fact name="Already there" id="there">{[p.same.length && `${p.same.length} the same`, p.kept.length && `${p.kept.length} different, kept as they are`].filter(Boolean).join(', ')}</Fact>}
        <Fact name="Access rules" id="rules">{[p.rules.copied && `${p.rules.copied} copied first, before the files`, p.rules.replaced && `${p.rules.replaced} replaced`, p.rules.kept.length && `${p.rules.kept.length} kept as they are in the target`].filter(Boolean).join(', ') || 'none of their own'}</Fact>
        <Fact name="Who can read" id="readers">Files without rules of their own: {whoText(p.readers)}</Fact>
        {job.from.webId !== job.to.webId && <Fact name="Your WebID"><span class="[overflow-wrap:anywhere]">{shortId(job.from.webId)} becomes {shortId(job.to.webId)} in the copies</span></Fact>}
      </Facts>
      {p.otherRules && <Note>The source uses access rules of another kind, which cannot be copied. The copies take on the rules of the target.</Note>}
      <Paths open tone="bad" title={`Cannot be copied: ${p.problems.length}`} items={p.problems.map((x) => ({ path: x.path, note: x.reason }))} />
      <Paths title={`New: ${p.add.length}`} items={p.add} />
      <Paths open title={`Will be replaced: ${p.replace.length}`} items={p.replace} />
      <Paths title={`Different in the target, kept: ${p.kept.length}`} items={p.kept} />
      <Paths title={`Access rules kept in the target: ${p.rules.kept.length}`} items={p.rules.kept} />
      {p.wider.length > 0 && (
        <div class="dk-transfer-wider my-3">
          <Note>{plural(p.wider.length, 'item')} could be read by more people than now: {who}.</Note>
          <Paths open title={`Readable by more people: ${p.wider.length}`} items={p.wider.map((w) => ({ path: w.path, note: w.who }))} />
          <Switch id="dk-transfer-understood" checked={understood} onChange={onUnderstood} label="Copy them anyway" />
        </div>
      )}
      {p.checkFile && <Muted class="mt-3 text-sm">An empty check file is created in the target for a moment and removed again. It shows whether both addresses are the same folder, and whether the server protects files that were just changed.</Muted>}
      <Actions>
        <Button variant="primary" class="dk-transfer-start" disabled={p.wider.length > 0 && !understood} onClick={onStart}>{n ? `Copy ${plural(n, 'file')}` : 'Nothing to copy, compare again'}</Button>
        <Button onClick={onBack}>Back</Button>
      </Actions>
    </div>
  )
}
