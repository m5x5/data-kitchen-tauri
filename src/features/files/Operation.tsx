/**
 * One copy, move or delete from plan to result: looks at both sides, shows what will happen and
 * what is in the way, runs with progress, and lists everything that failed. Used by the file
 * manager page and by the pod browser.
 */
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { CircleAlert, CircleCheck, CircleSlash, FileText, Folder, TriangleAlert } from 'lucide-preact'
import { Button, cn, Dialog, ErrorText, Field, Muted, Segmented, Spinner, Switch } from '../../ui/kit'
import { store } from '../../store'
import { countText, makePlan, plural } from './engine/plan'
import { runPlan } from './engine/run'
import type { Action, ConflictMode, Entry, Job, Plan, Progress, Result, Space } from './engine/types'
import { bytesText, forget, label } from './format'
import { protectedRoots, webIdFor, type Session } from './sessions'

export interface OperationRequest {
  action: Action
  jobs: Job[]
  source: Space
  target?: Space
  targetSession?: Session
}

const VERB: Record<Action, { button: string; doing: string; done: string }> = {
  copy: { button: 'Copy', doing: 'Copying', done: 'Copied' },
  move: { button: 'Move', doing: 'Moving', done: 'Moved' },
  delete: { button: 'Delete', doing: 'Deleting', done: 'Deleted' },
}
const CONFLICT: { value: ConflictMode; label: string; hint: string }[] = [
  { value: 'keep-target', label: 'Keep target', hint: 'Files that exist in the target stay as they are. Only missing files are added.' },
  { value: 'keep-source', label: 'Keep source', hint: 'Files that exist in the target are overwritten. Files that only the target has stay.' },
  { value: 'replace', label: 'Replace', hint: 'The target becomes the same as the source. Files that only the target has are deleted.' },
]

type State =
  | { step: 'planning'; looked: number }
  | { step: 'failed'; message: string }
  | { step: 'planned'; plan: Plan }
  | { step: 'running'; plan: Plan; progress: Progress | null; stopping: boolean }
  | { step: 'done'; plan: Plan; result: Result }

const removedText = (p: Plan) => countText(p.removals.filter((e) => !e.container).length, p.removals.filter((e) => e.container).length)

export function Operation(props: { request: OperationRequest; onClose: () => void; onBusy?: (busy: boolean) => void; onDone?: (r: Result) => void; actions?: ComponentChildren }) {
  const { request: req } = props
  const [conflict, setConflict] = useState<ConflictMode>('keep-target')
  const [withAcl, setWithAcl] = useState(true)
  const [round, setRound] = useState(0)
  const [state, setState] = useState<State>({ step: 'planning', looked: 0 })
  const [confirming, setConfirming] = useState(false)
  const running = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const pods = req.source.kind === 'pod' && req.target?.kind === 'pod'
  const key = JSON.stringify([req.action, req.jobs, conflict, withAcl, round])
  useEffect(() => {
    const abort = new AbortController()
    setState({ step: 'planning', looked: 0 })
    makePlan({
      ...req, conflict, withAcl: withAcl && pods, protectedRoots: protectedRoots(), signal: abort.signal,
      onProgress: (looked) => { if (!abort.signal.aborted && looked % 5 === 1) setState({ step: 'planning', looked }) },
    }).then(
      (plan) => { if (!abort.signal.aborted) setState({ step: 'planned', plan }) },
      (e) => { if (!abort.signal.aborted) setState({ step: 'failed', message: (e as Error).message }) },
    )
    return () => abort.abort()
  }, [key])

  const start = async (plan: Plan) => {
    setConfirming(false)
    const abort = new AbortController()
    running.current = abort
    props.onBusy?.(true)
    setState({ step: 'running', plan, progress: null, stopping: false })
    let last = 0
    let result: Result
    try {
      result = await runPlan(plan, {
        signal: abort.signal,
        targetWebId: plan.items[0] ? webIdFor(req.targetSession ?? 'auto', plan.items[0].target) : null,
        onProgress: (progress) => {
          if (Date.now() - last < 80) return
          last = Date.now()
          if (mounted.current) setState({ step: 'running', plan, progress, stopping: abort.signal.aborted })
        },
      })
    } catch (e) {
      props.onBusy?.(false)
      return setState({ step: 'failed', message: (e as Error).message })
    }
    forget([...plan.items.flatMap((i) => (plan.action === 'move' ? [i.target, i.source] : [i.target])), ...plan.removals.map((r) => r.url)])
    props.onBusy?.(false)
    props.onDone?.(result)
    if (mounted.current) setState({ step: 'done', plan, result })
    else store.toast(result.ok ? 'success' : 'error', headline(plan, result))
  }

  const options = req.action !== 'delete' && (state.step === 'planned' || state.step === 'planning' || state.step === 'failed') && (
    <div class="dk-file-options">
      <Field label="If something exists in the target" hint={CONFLICT.find((c) => c.value === conflict)!.hint}>
        <Segmented<ConflictMode> value={conflict} onChange={setConflict} options={CONFLICT.filter((c) => c.value !== 'replace' || req.target?.kind === 'pod')} />
      </Field>
      {pods && <Switch label="Copy permissions, too (.acl)" checked={withAcl} onChange={setWithAcl} />}
    </div>
  )

  if (state.step === 'planning') {
    return (
      <div aria-busy="true">
        {options}
        <p class="my-3 flex items-center gap-2 text-muted" aria-live="polite"><Spinner />Looking at source and target{state.looked > 1 ? ` (${plural(state.looked, 'place')} so far)` : ''}…</p>
        <Buttons><Button onClick={props.onClose}>Cancel</Button></Buttons>
      </div>
    )
  }
  if (state.step === 'failed') {
    return (
      <div>
        {options}
        <ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" />{state.message}</ErrorText>
        <Buttons><Button onClick={props.onClose}>Close</Button><Button onClick={() => setRound(round + 1)}>Try again</Button></Buttons>
      </div>
    )
  }

  if (state.step === 'planned') {
    const { plan } = state
    const writes = plan.items.filter((i) => i.do === 'write')
    const files = writes.filter((i) => !i.container).length
    const newFolders = writes.filter((i) => i.container && !i.exists).length
    const blocked = plan.items.filter((i) => i.do === 'blocked')
    const nothing = plan.action === 'delete' ? !plan.removals.length : !files && !newFolders && !plan.removals.length
    const ask = plan.removals.length > 0
    const what = plan.action === 'delete' ? removedText(plan) : countText(files, newFolders)
    return (
      <div class="dk-file-plan">
        {options}
        {plan.problems.length > 0 ? plan.problems.map((p) => <ErrorText key={p}><CircleAlert size={14} class="mt-0.5 shrink-0" />{p}</ErrorText>) : (
          <div class="my-3 rounded-xl border border-border bg-chrome-2 px-4 py-3">
            <Jobs plan={plan} />
            <dl class="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-base [&_dt]:text-muted">
              <dt>{plan.action === 'delete' ? 'Will be deleted' : 'In the source'}</dt>
              <dd class="font-medium" data-plan="total">{countText(plan.files, plan.folders)}{plan.bytes ? `, ${bytesText(plan.bytes)}` : ''}</dd>
              {plan.action !== 'delete' && <><dt>Exist in the target</dt><dd data-plan="conflicts">{plan.conflicts.length ? `${plural(plan.conflicts.length, 'file')}, ${plan.conflict === 'keep-target' ? 'will be left out' : 'will be overwritten'}` : 'none'}</dd></>}
              {plan.action !== 'delete' && plan.removals.length > 0 && <><dt>Only in the target</dt><dd class="font-medium text-bad" data-plan="removals">{removedText(plan)}, will be deleted</dd></>}
              {blocked.length > 0 && <><dt>Not possible</dt><dd class="text-bad">{plural(blocked.length, 'item')}</dd></>}
            </dl>
          </div>
        )}
        <List title={`${plan.conflicts.length} existing`} items={plan.conflicts.map((c) => ({ url: c.target }))} />
        <List title={plan.action === 'delete' ? 'Everything that will be deleted' : 'Only in the target, will be deleted'} items={plan.removals} />
        <List title="Not possible" open tone="bad" items={blocked.map((b) => ({ url: b.target, note: b.reason }))} />
        <List title="Cannot be looked at" open tone="bad" items={plan.scanFailures.map((f) => ({ url: f.url, note: f.message }))} />
        {plan.warnings.map((w) => <p key={w} class="my-1.5 flex items-start gap-1.5 text-sm"><TriangleAlert size={14} class="mt-0.5 shrink-0 text-warn" />{w}</p>)}
        <Buttons>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button onClick={() => setRound(round + 1)}>Check again</Button>
          <Button variant="primary" class="dk-file-start" disabled={plan.problems.length > 0 || nothing} onClick={() => (ask ? setConfirming(true) : void start(plan))}>
            {nothing && !plan.problems.length ? 'Nothing to do' : `${VERB[plan.action].button} ${what}${ask ? '…' : ''}`}
          </Button>
        </Buttons>
        {confirming && <Confirm plan={plan} onCancel={() => setConfirming(false)} onYes={() => void start(plan)} />}
      </div>
    )
  }

  if (state.step === 'running') {
    const p = state.progress
    const pct = p?.total ? Math.round((p.done / p.total) * 100) : 0
    const doing = !p || p.phase === 'copy' ? VERB[state.plan.action].doing : p.phase === 'permissions' ? 'Setting permissions' : 'Deleting'
    return (
      <div class="my-3">
        <p class="mb-1.5 flex items-center gap-2 text-base" aria-live="polite"><Spinner />{doing}{p ? ` ${p.done} of ${p.total}` : ''}{p?.bytes ? `, ${bytesText(p.bytes)}` : ''}</p>
        <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress" class="h-1.5 overflow-hidden rounded-full bg-border"><div class="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} /></div>
        <p class="mt-1.5 h-5 truncate font-mono text-xs text-muted">{p?.current ? label(p.current) : ''}</p>
        <Buttons>
          <Button disabled={state.stopping} onClick={() => { running.current?.abort(); setState({ ...state, stopping: true }) }}>{state.stopping ? 'Finishing the current file…' : 'Stop'}</Button>
        </Buttons>
      </div>
    )
  }

  const { plan, result: r } = state
  return (
    <div class="dk-file-result my-3" data-ok={r.ok}>
      <p class="flex items-center gap-2 text-[15px] font-semibold" aria-live="polite">
        {r.ok ? <CircleCheck size={18} class="text-ok" /> : r.cancelled ? <CircleSlash size={18} class="text-warn" /> : <CircleAlert size={18} class="text-bad" />}
        {headline(plan, r)}
      </p>
      <Muted class="mt-1 text-sm">{details(r)}</Muted>
      <List title={`${plural(r.failures.length, 'failure')}`} open tone="bad" items={r.failures.map((f) => ({ url: f.url, note: `${f.step}: ${f.message}` }))} />
      <List title={`${plural(r.kept.length, 'file')} still at the source`} items={r.kept.map((k) => ({ url: k.url, note: k.reason }))} />
      <List title="Notes" open items={r.notes.map((n) => ({ url: n }))} />
      <Buttons>
        {props.actions}
        {!r.ok && <Button onClick={() => setRound(round + 1)}>Plan again</Button>}
        <Button variant="primary" onClick={props.onClose}>Close</Button>
      </Buttons>
    </div>
  )
}

function headline(plan: Plan, r: Result): string {
  const n = plan.action === 'delete' ? plural(r.deleted, 'item') : plural(r.copied, 'file')
  if (r.cancelled) return `Stopped. ${VERB[plan.action === 'move' && !r.deleted ? 'copy' : plan.action].done} ${n} before that.`
  if (r.failures.length) return `${VERB[plan.action === 'move' && !r.deleted ? 'copy' : plan.action].done} ${n}, ${plural(r.failures.length, 'failure')}`
  return `${VERB[plan.action].done} ${n}`
}

function details(r: Result): string {
  const out: string[] = []
  if (r.action !== 'delete') out.push(`${plural(r.verified, 'file')} read back and compared`)
  if (r.foldersCreated) out.push(`${plural(r.foldersCreated, 'folder')} created`)
  if (r.skipped) out.push(`${r.skipped} left out because they exist`)
  if (r.permissions) out.push(`${plural(r.permissions, 'permission file')} copied`)
  if (r.action !== 'delete' && r.deleted) out.push(`${plural(r.deleted, 'item')} deleted`)
  return out.join(', ')
}

function Jobs({ plan }: { plan: Plan }) {
  return (
    <ul class="flex flex-col gap-1.5">
      {plan.jobs.slice(0, 6).map((j) => (
        <li key={j.source} class="grid grid-cols-[max-content_1fr] items-baseline gap-x-2 font-mono text-[12px] [overflow-wrap:anywhere]">
          <span class="font-sans text-xs text-muted">{plan.action === 'delete' ? 'Delete' : 'From'}</span><span>{label(j.source)}</span>
          {j.target && <><span class="font-sans text-xs text-muted">To</span><span>{label(j.target)}</span></>}
        </li>
      ))}
      {plan.jobs.length > 6 && <li class="text-sm text-muted">and {plan.jobs.length - 6} more</li>}
    </ul>
  )
}

const SHOWN = 200
function List({ title, items, open, tone }: { title: string; items: (Partial<Entry> & { url: string; note?: string })[]; open?: boolean; tone?: 'bad' }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  return (
    <details class="my-2 text-sm" open={open}>
      <summary class={cn('cursor-pointer py-0.5 font-medium', tone === 'bad' && 'text-bad')}>{title}</summary>
      <ul class="mt-1 max-h-52 overflow-auto rounded-lg border border-border bg-bg px-2.5 py-1.5 select-text">
        {(all ? items : items.slice(0, SHOWN)).map((i, n) => (
          <li key={n} class="flex items-start gap-1.5 py-0.5 [overflow-wrap:anywhere]">
            {i.container != null && (i.container ? <Folder size={13} class="mt-0.5 shrink-0 text-muted" /> : <FileText size={13} class="mt-0.5 shrink-0 text-muted" />)}
            <span><span class={/^[\w-]+:\/\//.test(i.url) ? 'font-mono text-[12px]' : ''}>{label(i.url)}</span>{i.note && <span class="text-muted"> ({i.note})</span>}</span>
          </li>
        ))}
        {!all && items.length > SHOWN && <li><Button size="sm" onClick={() => setAll(true)}>Show all {items.length}</Button></li>}
      </ul>
    </details>
  )
}

function Buttons({ children }: { children: ComponentChildren }) {
  return <div class="mt-4 flex flex-wrap items-center justify-end gap-2">{children}</div>
}

function Confirm({ plan, onCancel, onYes }: { plan: Plan; onCancel: () => void; onYes: () => void }) {
  const cancel = useRef<HTMLDivElement>(null)
  useEffect(() => { cancel.current?.querySelector('button')?.focus() }, [])
  const n = removedText(plan)
  const places = plan.action === 'delete' ? plan.jobs.map((j) => j.source) : plan.jobs.map((j) => j.target!)
  return (
    <Dialog id="dk-file-confirm" title={`Delete ${n}?`} icon={<TriangleAlert size={18} class="text-bad" />} onClose={onCancel}>
      <p class="text-base">{plan.action === 'delete' ? 'This deletes:' : 'These are only in the target and will be deleted there:'}</p>
      <ul class="my-2 max-h-40 overflow-auto font-mono text-[12px] [overflow-wrap:anywhere]">{places.map((p) => <li key={p}>{label(p)}</li>)}</ul>
      <Muted class="text-sm">There is no undo and no trash in a pod.</Muted>
      <div ref={cancel} class="mt-4 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button class="dk-file-confirm-yes !border-bad !bg-bad !text-white" onClick={onYes}>Delete {n}</Button>
      </div>
    </Dialog>
  )
}
