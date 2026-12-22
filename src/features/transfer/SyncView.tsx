/** The list of synced folders, and the way to a new one. */
import { useEffect, useReducer, useRef, useState } from 'preact/hooks'
import { ArrowLeftRight, Pause, Play, Plus, RefreshCw } from 'lucide-preact'
import { Button, Dot, Field, H2, Input, Muted, type DotState } from '../../ui/kit'
import { store } from '../../store'
import { Select } from '../accounts/parts'
import { ago } from '../shared'
import { anyone, whoText } from './access'
import { offline, ownPods, pairs, sideAt, sideName } from './app'
import { copyAddress } from './copy'
import { plural } from './login'
import type { Pair } from './pairs'
import { Actions, ActsAs, Address, Confirm, expand, Fact, Facts, Failure, FolderField, LogInFirst, message, Note, Offline, Paths, sizeText, tryExpand, useApp, value, Working } from './parts'
import { actionText, type SyncPreview } from './sync'

const EVERY = [[1, 'Every minute'], [5, 'Every 5 minutes'], [15, 'Every 15 minutes'], [60, 'Every hour'], [0, 'Only when I press Sync now']] as const
const names = (p: Pick<Pair, 'a' | 'b'>) => ({ a: sideName(p.a.url, p.b.url), b: sideName(p.b.url, p.a.url) })

function usePairs() {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => { const off = pairs.subscribe(() => redraw(0)); redraw(0); return off }, [])
}

export function SyncView({ initial }: { initial: string }) {
  useApp()
  usePairs()
  const [adding, setAdding] = useState(!!initial)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { pairs.load().catch((e) => setError(message(e))) }, [])
  if (error) return <div class="my-4"><Failure>The list of synced folders could not be read: {error}</Failure></div>
  if (!pairs.loaded) return <p class="my-4 text-muted" aria-live="polite">Loading…</p>
  if (adding) return <NewSync initial={initial} onClose={() => setAdding(false)} />
  const loggedIn = ownPods().length > 0
  return (
    <div>
      <Muted>A synced folder is the same in two pods. Changes go both ways while Data Kitchen is open. Access rules and profile cards are not synced.</Muted>
      {!pairs.list.length && (loggedIn
        ? <p class="my-6 text-base">No folder is synced yet.</p>
        : <LogInFirst>Syncing needs a login in both pods. You are not logged in to any pod.</LogInFirst>)}
      {pairs.list.length > 0 && <ul class="dk-sync-list my-4 divide-y divide-border border-y border-border">{pairs.list.map((p) => <PairRow key={p.id} p={p} />)}</ul>}
      {loggedIn && <Button variant={pairs.list.length ? 'default' : 'primary'} class="dk-sync-add" onClick={() => setAdding(true)}><Plus size={14} />Sync a folder…</Button>}
    </div>
  )
}

function status(p: Pair): { dot: DotState; text: string } {
  const run = pairs.running.get(p.id)
  if (run) return { dot: 'starting', text: run.total ? `Syncing, ${run.done} of ${run.total}` : 'Looking for changes' }
  if (p.review) return { dot: 'failed', text: 'Stopped until you look at it' }
  if (p.paused) return { dot: 'stopped', text: 'Paused' }
  const wait = pairs.waiting(p)
  if (wait) return { dot: 'stopped', text: wait }
  const next = p.minutes && p.nextAt > Date.now() ? ` Next try in ${plural(Math.ceil((p.nextAt - Date.now()) / 60_000), 'minute')}.` : ''
  if (offline(p.a.url, p.b.url)) return { dot: 'stopped', text: 'This Mac is offline. Syncing goes on when it is online again.' }
  if (p.error) return { dot: 'failed', text: `${p.failures > 1 ? `Failed ${p.failures} times in a row.` : p.failures ? 'The last sync failed.' : 'The last sync was not finished.'}${next}` }
  if (p.last?.failed) return { dot: 'failed', text: `${plural(p.last.failed, 'item')} could not be synced.${next}` }
  if (!p.last) return { dot: 'stopped', text: 'Not synced yet' }
  return { dot: 'running', text: `In sync, checked ${ago(p.last.at)}` }
}

function PairRow({ p }: { p: Pair }) {
  const [reviewing, setReviewing] = useState(false)
  const [stopping, setStopping] = useState(false)
  const s = status(p)
  const running = pairs.running.has(p.id)
  const wait = pairs.waiting(p)
  const n = names(p)
  const act = (job: Promise<unknown>) => void job.catch((e) => store.toast('error', message(e)))
  const review = async () => {
    // The local pod has another address now: compare from the start.
    const f = p.a.local !== undefined || p.b.local !== undefined
    const base = store.pod?.podUrl
    if (f && base && [p.a, p.b].some((x) => x.local !== undefined && base + x.local !== x.url)) await pairs.rebase(p.id, (path) => base + path)
    setReviewing(true)
  }
  return (
    <li class="dk-sync-pair py-4" data-id={p.id} data-state={running ? 'running' : p.review ? 'review' : p.paused ? 'paused' : p.error || p.last?.failed ? 'failed' : p.last ? 'ok' : 'new'}>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5"><Address url={p.a.url} /><ArrowLeftRight size={14} class="shrink-0 text-muted" aria-label="in sync with" /><Address url={p.b.url} /></div>
      <p class="mt-1.5 flex items-center gap-2 text-base" aria-live="polite"><Dot state={s.dot} />{s.text}</p>
      {p.error && !running && <div class="mt-1"><Failure>{p.error}</Failure></div>}
      {p.review && !reviewing && !running && <Note>{p.review} Nothing more is synced until you have looked at it.</Note>}
      {p.last && p.last.items.length > 0 && !reviewing && (
        <Paths open={p.last.failed > 0} title={`Last changes: ${p.last.total}`} items={p.last.items.map((i) => ({ path: i.path, note: actionText(i, n) }))} />
      )}
      {reviewing ? (
        <Check pair={p} onClose={() => setReviewing(false)} onAgree={(seen) => { setReviewing(false); act(pairs.approve(p.id, seen.agreement)) }} yes="Continue syncing" />
      ) : (
        <Actions>
          {running
            ? <Button onClick={() => pairs.cancel(p.id)}>Cancel</Button>
            : p.review
              ? <Button variant="primary" class="dk-sync-review" disabled={!!wait && !/address/.test(wait)} onClick={() => act(review())}>Look at it…</Button>
              : <Button class="dk-sync-now" disabled={!!wait} onClick={() => act(pairs.run(p.id))}><RefreshCw size={14} />Sync now</Button>}
          {!p.review && <Button class="dk-sync-pause" onClick={() => act(pairs.pause(p.id, !p.paused))}>{p.paused ? <><Play size={14} />Resume</> : <><Pause size={14} />Pause</>}</Button>}
          <Select aria-label="When to sync" value={String(p.minutes)} onChange={(e) => act(pairs.setMinutes(p.id, Number(value(e))))}>{EVERY.map(([m, t]) => <option key={m} value={String(m)}>{t}</option>)}</Select>
          <span class="flex-1" />
          <Button variant="danger" class="dk-sync-stop" onClick={() => setStopping(true)}>Stop syncing…</Button>
        </Actions>
      )}
      {stopping && (
        <Confirm id="dk-sync-confirm" title="Stop syncing these folders?" yes="Stop syncing" onNo={() => setStopping(false)} onYes={() => { setStopping(false); act(pairs.remove(p.id)) }}>
          Nothing is deleted. Both folders stay as they are, and later changes stay in the pod where they are made.
        </Confirm>
      )}
    </li>
  )
}

function NewSync({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [folder, setFolder] = useState(initial)
  const [into, setInto] = useState('')
  /** The address on the other side, once it was typed by hand. */
  const [typed, setTyped] = useState<string | null>(null)
  const [minutes, setMinutes] = useState(5)
  const [error, setError] = useState<string | null>(null)
  const [pair, setPair] = useState<Pick<Pair, 'a' | 'b' | 'minutes'> | null>(null)
  const from = tryExpand(folder)
  const at = tryExpand(into)
  const suggested = from?.endsWith('/') && at?.endsWith('/') ? copyAddress(from, at) : ''
  const second = typed ?? suggested
  if (!ownPods().length) return <LogInFirst>Syncing needs a login in both pods. You are not logged in to any pod.</LogInFirst>
  if (pair) return <><H2>What the first sync will do</H2><Check pair={pair} yes="Start syncing" onClose={() => setPair(null)} onAgree={(seen) => { void pairs.add(pair, seen.agreement).then(onClose, (e) => { setPair(null); setError(message(e)) }) }} /></>
  const check = () => {
    setError(null)
    try {
      const urls = [expand(folder), expand(second)]
      if (urls.some((u) => !u.endsWith('/'))) throw new Error('Only folders can be synced. Folder addresses end in "/".')
      const [a, b] = urls.map(sideAt)
      if (!a || !b) throw new Error(`Log in to the pod of the ${a ? 'second' : 'first'} folder first.`)
      setPair({ a, b, minutes })
    } catch (e) { setError(message(e)) }
  }
  return (
    <form class="dk-sync-new max-w-160" onSubmit={(e) => { e.preventDefault(); check() }}>
      <Offline urls={[from ?? '', tryExpand(second) ?? '']} />
      <Field label="Keep this folder in sync">
        <Input id="dk-sync-first" mono value={folder} placeholder="./notes/" onInput={(e) => setFolder(value(e))} />
        <ActsAs url={from} />
      </Field>
      <FolderField id="dk-sync-into" title="With a folder in" folder={into} onChange={(u) => { setInto(u); setTyped(null) }} avoid={from} />
      <Field label="Second folder" hint="It is created if it does not exist. Enter another address to use a folder with a different name.">
        <Input id="dk-sync-second" mono value={second} onInput={(e) => setTyped(value(e))} />
      </Field>
      <Field label="When to sync" hint={minutes ? 'While Data Kitchen is open. Nothing is synced while it is closed; it catches up at the next start.' : 'Nothing happens by itself.'}>
        <Select class="w-max" value={String(minutes)} onChange={(e) => setMinutes(Number(value(e)))}>{EVERY.map(([m, t]) => <option key={m} value={String(m)}>{t}</option>)}</Select>
      </Field>
      {error && <Failure>{error}</Failure>}
      <Actions><Button type="submit" variant="primary" class="dk-sync-check" disabled={!from || !second}>Check what will happen</Button><Button onClick={onClose}>Cancel</Button></Actions>
      <Muted class="mt-2 text-sm">Checking changes nothing.</Muted>
    </form>
  )
}

/** The rehearsal and the question. For the first sync, and when a sync stopped to ask. */
function Check({ pair, yes, onAgree, onClose }: { pair: Pick<Pair, 'a' | 'b'> & { id?: string }; yes: string; onAgree: (p: SyncPreview) => void; onClose: () => void }) {
  const [seen, setSeen] = useState<SyncPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [count, setCount] = useState({ done: 0, total: 0 })
  const [again, setAgain] = useState(0)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => {
    const own = new AbortController()
    abort.current = own
    let shown = 0
    setSeen(null)
    setError(null)
    pairs.preview(pair, { signal: own.signal, onProgress: (p) => { if (Date.now() - shown > 80 && !own.signal.aborted) { shown = Date.now(); setCount(p) } } })
      .then((p) => { if (!own.signal.aborted) setSeen(p) }, (e) => { if (!own.signal.aborted) setError(message(e)) })
    return () => own.abort()
  }, [again])
  if (error) return <div class="my-3"><Failure>{error}</Failure><Actions><Button onClick={() => setAgain(again + 1)}>Try again</Button><Button onClick={onClose}>Back</Button></Actions></div>
  if (!seen) return <Working text="Looking at both folders" {...count} onCancel={onClose} />
  const n = names(pair)
  const { a, b } = seen.changes
  const touched = a.replace.length + b.replace.length + a.delete.length + b.delete.length
  const counts = (c: typeof a) => [c.add.length && `${plural(c.add.length, 'new file')}`, c.replace.length && `${plural(c.replace.length, 'file')} changed`, c.delete.length && `${plural(c.delete.length, 'item')} deleted`].filter(Boolean).join(', ') || 'no changes'
  const failed = seen.items.filter((i) => i.action === 'failed')
  const both = seen.items.filter((i) => ['merged', 'conflict-copy', 'restored'].includes(i.action))
  const size = sizeText(seen.sizes)
  return (
    <div class="dk-sync-preview my-3 max-w-160" data-touched={touched}>
      <Facts>
        <Fact name="First folder"><Address url={pair.a.url} />{!seen.exists.a && <span class="text-muted"> (new)</span>}<br /><span data-fact="a">{counts(a)}</span></Fact>
        <Fact name="Second folder"><Address url={pair.b.url} />{!seen.exists.b && <span class="text-muted"> (new)</span>}<br /><span data-fact="b">{counts(b)}</span></Fact>
        {seen.same > 0 && <Fact name="Already the same">{plural(seen.same, 'file')}</Fact>}
        {size && <Fact name="To read">{size}</Fact>}
        <Fact name="Who can read" id="readers">{n.a}: {whoText(seen.readers.a)}<br />{n.b}: {whoText(seen.readers.b)}</Fact>
      </Facts>
      {(['a', 'b'] as const).map((s) => seen.agreement.wider[s] && <Note key={s}>Files that arrive in {n[s]} could be read there by {seen.agreement.wider[s]}, who cannot read the originals.</Note>)}
      {(anyone(seen.readers.a) || anyone(seen.readers.b)) && both.some((i) => i.action === 'merged') && <Note>When a document is merged, replaced values stay in its history. Everyone who can read the document can read them.</Note>}
      {(['a', 'b'] as const).map((s) => <Paths key={s} open tone="bad" title={`Will be deleted in ${n[s]}: ${seen.changes[s].delete.length}`} items={seen.changes[s].delete} />)}
      <Paths open title={`Different on both sides: ${both.length}`} items={both.map((i) => ({ path: i.path, note: i.action === 'merged' ? 'merged; where both have a value, the later one wins' : i.action === 'conflict-copy' ? 'the newer version stays, the other is kept next to it under a new name' : 'deleted on one side, kept because it was changed on the other' }))} />
      <Paths open tone="bad" title={`Cannot be synced: ${failed.length}`} items={failed.map((i) => ({ path: i.path, note: i.detail }))} />
      {(['a', 'b'] as const).map((s) => <Paths key={s} title={`New in ${n[s]}: ${seen.changes[s].add.length}`} items={seen.changes[s].add} />)}
      {(['a', 'b'] as const).map((s) => <Paths key={s} title={`Changed in ${n[s]}: ${seen.changes[s].replace.length}`} items={seen.changes[s].replace} />)}
      <Muted class="mt-3 text-sm">Later, what you delete in one folder is deleted in the other, too. You are asked first only when a whole folder, or many files at once, are gone.</Muted>
      <Muted class="mt-2 text-sm">First, an empty check file is created in each folder for a moment and removed again. It shows whether one folder is inside the other.</Muted>
      <Actions><Button variant="primary" class="dk-sync-agree" onClick={() => onAgree(seen)}>{seen.agreement.wider.a || seen.agreement.wider.b ? `${yes} anyway` : yes}</Button><Button onClick={onClose}>Back</Button></Actions>
    </div>
  )
}
