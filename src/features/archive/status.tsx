/** What is being copied to or from Pod Archive, bottom left. */
import { useEffect, useReducer } from 'preact/hooks'
import { ArchiveRestore, Archive, X } from 'lucide-preact'
import { Button, IconButton, Spinner, cn } from '../../ui/kit'

export interface Transfer {
  id: number
  direction: 'out' | 'in'
  state: 'running' | 'asking' | 'done' | 'partial' | 'failed'
  title: string
  detail?: string
  /** The folder that is written to. */
  address?: string
  done?: number
  total?: number
  cancel?: () => void
  /** An open question; the copy waits for it. */
  question?: { yes: string; answer: (yes: boolean, event: Event) => void }
  /** Files the person should know about, with a line that says why. */
  list?: { label: string; files: string[] }[]
  /** Something to act on. The card then stays until it is dismissed. */
  warning?: string
  action?: { label: string; run: () => void }
}

let transfers: Transfer[] = []
let nextId = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function dismiss(id: number) {
  transfers = transfers.filter((t) => t.id !== id)
  emit()
}

export function addTransfer(t: Omit<Transfer, 'id'>): (patch: Partial<Transfer>) => void {
  const id = ++nextId
  transfers = [...transfers, { ...t, id }]
  emit()
  return (patch) => {
    transfers = transfers.map((x) => (x.id === id ? { ...x, ...patch } : x))
    emit()
    if (patch.state === 'done' && !patch.list?.length && !patch.warning) setTimeout(() => dismiss(id), 8000)
  }
}

export function TransferList() {
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => { const f = () => force(0); subs.add(f); f(); return () => void subs.delete(f) }, [])
  return (
    <div class="fixed bottom-4 left-4 z-70 flex w-85 max-w-[calc(100vw-32px)] flex-col gap-2" role="status" aria-label="Pod Archive transfers">
      {transfers.map((t) => <TransferCard key={t.id} t={t} />)}
    </div>
  )
}

function TransferCard({ t }: { t: Transfer }) {
  const Icon = t.direction === 'out' ? Archive : ArchiveRestore
  const share = t.total ? Math.min(1, (t.done ?? 0) / t.total) : 0
  return (
    <div class="dk-transfer rounded-[10px] border border-border bg-bg px-3 py-2.5 text-base text-fg shadow-pop" data-state={t.state}>
      <div class="flex items-start gap-2">
        <span class={cn('mt-0.5', t.state === 'failed' ? 'text-bad' : t.state === 'done' ? 'text-ok' : t.state === 'asking' ? 'text-accent' : t.state === 'partial' ? 'text-warn' : 'text-muted')}>
          {t.state === 'running' ? <Spinner size={15} /> : <Icon size={15} aria-hidden />}
        </span>
        <div class="min-w-0 flex-1">
          <div class="break-words">{t.title}</div>
          {t.address && <div class="mt-0.5 font-mono text-[12px] break-all whitespace-pre-line text-muted">{t.address}</div>}
          {t.detail && <div class="mt-0.5 text-sm break-words text-muted">{t.detail}</div>}
          {t.warning && <div class="mt-1.5 text-sm break-words text-warn">{t.warning}</div>}
          {t.list?.map((l) => (
            <div class="mt-1.5 text-sm" key={l.label}>
              <div class="break-words">{l.label}</div>
              <ul class="mt-0.5 max-h-32 overflow-y-auto font-mono text-[12px] text-muted" tabIndex={0} aria-label={l.label}>
                {l.files.map((f) => <li class="[overflow-wrap:anywhere]" key={f}>{f}</li>)}
              </ul>
            </div>
          ))}
        </div>
        {t.state !== 'running' && t.state !== 'asking' && <IconButton label="Dismiss" onClick={() => dismiss(t.id)}><X size={14} /></IconButton>}
      </div>
      {t.state === 'running' && (
        <div class="mt-2 flex items-center gap-2.5">
          <div class="h-1 flex-1 overflow-hidden rounded-full bg-hover" role="progressbar" aria-valuemin={0} aria-valuemax={t.total} aria-valuenow={t.done}>
            <div class="h-full rounded-full bg-accent transition-[width]" style={{ width: `${share * 100}%` }} />
          </div>
          {t.cancel && <Button size="sm" onClick={t.cancel}>Cancel</Button>}
        </div>
      )}
      {t.question && (
        <div class="mt-2 flex justify-end gap-2">
          <Button size="sm" onClick={(e) => t.question!.answer(false, e)}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={(e) => t.question!.answer(true, e)}>{t.question.yes}</Button>
        </div>
      )}
      {t.action && <div class="mt-2 flex justify-end"><Button size="sm" onClick={() => { t.action!.run(); dismiss(t.id) }}>{t.action.label}</Button></div>}
    </div>
  )
}
