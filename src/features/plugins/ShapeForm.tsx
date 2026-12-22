/** A form drawn from the fields of a SHACL shape (form.ts). */
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-preact'
import { Button, cn, ErrorText, IconButton, Input, Switch } from '../../ui/kit'
import { emptyRecord, type Draft, type Field, type Value } from './form'
import type { Problem } from './shacl'

const textOf = (v: Value): string => ('iri' in v ? v.iri : 'text' in v ? v.text : '')
const inputType: Partial<Record<Field['kind'], string>> = { date: 'date', datetime: 'datetime-local', iri: 'url' }

export interface ShapeFormProps {
  fields: Field[]
  draft: Draft
  problems: Problem[]
  onChange: (d: Draft) => void
  /** Properties shown but not editable. */
  locked?: string[]
}

export function ShapeForm({ fields, draft, problems, onChange, locked = [] }: ShapeFormProps) {
  const set = (path: string, v: Value[]) => onChange({ ...draft, values: { ...draft.values, [path]: v } })
  return (
    <div class="flex flex-col gap-3.5">
      {fields.map((f) => (
        <FieldRow key={f.path} field={f} values={draft.values[f.path] ?? []} problems={problems} node={draft.id} locked={locked.includes(f.path)} onChange={(v) => set(f.path, v)} />
      ))}
    </div>
  )
}

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function FieldRow({ field: f, values, problems, node, locked, onChange }: { field: Field; values: Value[]; problems: Problem[]; node: string; locked: boolean; onChange: (v: Value[]) => void }) {
  const own = problems.filter((p) => p.path === f.path && (p.node === node || !node))
  const many = f.max > 1
  const id = `f-${node.replace(/\W/g, '')}-${f.path.replace(/\W/g, '')}`
  return (
    <div class="flex flex-col gap-1.5" data-field={f.name} role="group" aria-labelledby={id}>
      <span id={id} class="text-base font-medium">{title(f.name)}{f.min > 0 && <span class="text-muted" title="Needed"> *</span>}</span>
      {f.kind === 'record' ? <Records field={f} values={values} problems={problems} onChange={onChange} />
        : f.kind === 'choice' && many ? (
          <div class="flex flex-wrap gap-x-5">
            {f.choices.map((c) => (
              <Switch key={c.value} label={c.label} checked={values.some((v) => textOf(v) === c.value)}
                onChange={(on) => onChange(on ? [...values, c.iri ? { iri: c.value } : { text: c.value }] : values.filter((v) => textOf(v) !== c.value))} />
            ))}
          </div>
        ) : many ? (
          <div class="flex flex-col gap-1.5">
            {values.map((v, i) => (
              <div key={i} class="flex items-center gap-1.5">
                <One field={f} value={v} label={`${f.name} ${i + 1}`} locked={locked} bad={own.length > 0} onChange={(x) => onChange(values.map((o, n) => (n === i ? x : o)))} />
                {!locked && <IconButton size="icon-sm" label={`Remove ${f.name} ${i + 1}`} onClick={() => onChange(values.filter((_, n) => n !== i))}><X size={14} /></IconButton>}
              </div>
            ))}
            {!locked && <Button size="sm" class="self-start" onClick={() => onChange([...values, { text: '' }])}><Plus size={13} />Add</Button>}
          </div>
        ) : <One field={f} value={values[0] ?? { text: '' }} label={f.name} locked={locked} bad={own.length > 0} onChange={(v) => onChange([v])} />}
      {f.hint && <span class="text-xs text-muted">{f.hint}</span>}
      {[...new Set(own.map((p) => p.message))].map((m) => <ErrorText key={m}>{m}</ErrorText>)}
    </div>
  )
}

function One({ field: f, value, label, locked, bad, onChange }: { field: Field; value: Value; label: string; locked: boolean; bad: boolean; onChange: (v: Value) => void }) {
  const text = textOf(value)
  const input = 'h-8 w-full rounded-[7px] border border-border bg-input px-2 text-base text-fg focus:border-accent focus:outline-none focus:ring-3 focus:ring-ring disabled:opacity-60'
  if (f.kind === 'boolean') return <Switch label={title(label)} checked={text === 'true' || text === '1'} onChange={(v) => onChange({ text: String(v) })} />
  if (f.kind === 'choice') {
    const known = !text || f.choices.some((c) => c.value === text)
    return (
      <select class={cn(input, bad && 'border-bad')} aria-label={title(label)} disabled={locked} value={text}
        onChange={(e) => { const v = (e.target as HTMLSelectElement).value; const c = f.choices.find((x) => x.value === v); onChange(c?.iri ? { iri: v } : { text: v }) }}>
        {(f.min === 0 || !text) && <option value="">{f.min === 0 ? 'Not set' : 'Choose…'}</option>}
        {!known && <option value={text}>{text}</option>}
        {f.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
    )
  }
  const number = f.kind === 'integer' || f.kind === 'decimal'
  const long = !f.either && f.kind === 'text' && text.length > 70
  if (long) {
    return <textarea class={cn(input, 'h-16 resize-y py-1.5', bad && 'border-bad')} aria-label={title(label)} disabled={locked} value={text} onInput={(e) => onChange({ text: (e.target as HTMLTextAreaElement).value })} />
  }
  return (
    <Input class={cn('w-full', bad && 'border-bad')} aria-label={title(label)} aria-invalid={bad} {...{ disabled: locked }} type={inputType[f.kind] ?? 'text'} inputMode={number ? 'decimal' : undefined}
      mono={f.kind === "iri"} value={text}
      onInput={(e) => { const v = (e.target as HTMLInputElement).value; onChange('iri' in value || f.kind === 'iri' ? { iri: v } : { text: v }) }} />
  )
}

/** Nested records, e.g. search engines: in order when the shape sorts them. */
function Records({ field: f, values, problems, onChange }: { field: Field; values: Value[]; problems: Problem[]; onChange: (v: Value[]) => void }) {
  const inner = f.fields.filter((x) => x.path !== f.sortBy)
  const move = (i: number, to: number) => { const next = [...values]; next.splice(to, 0, next.splice(i, 1)[0]); onChange(next) }
  return (
    <div class="flex flex-col gap-2">
      {values.map((v, i) => ('record' in v ? (
        <div key={v.record.id || i} class="flex items-start gap-2 rounded-lg border border-border bg-bg p-2.5">
          <div class="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-x-3">
            <CompactForm fields={inner} draft={v.record} problems={problems} onChange={(record) => onChange(values.map((o, n) => (n === i ? { record } : o)))} />
          </div>
          <div class="flex shrink-0">
            {f.sortBy && <>
              <IconButton size="icon-sm" label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={14} /></IconButton>
              <IconButton size="icon-sm" label="Move down" disabled={i === values.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} /></IconButton>
            </>}
            <IconButton size="icon-sm" variant="danger" label="Remove" onClick={() => onChange(values.filter((_, n) => n !== i))}><X size={14} /></IconButton>
          </div>
        </div>
      ) : null))}
      <Button size="sm" class="self-start" onClick={() => onChange([...values, { record: emptyRecord(f.fields) }])}><Plus size={13} />Add</Button>
    </div>
  )
}

function CompactForm({ fields, draft, problems, onChange }: { fields: Field[]; draft: Draft; problems: Problem[]; onChange: (d: Draft) => void }) {
  return (
    <>
      {fields.map((f) => {
        const own = draft.id ? problems.filter((p) => p.path === f.path && p.node === draft.id) : []
        return (
          <label key={f.path} class="flex min-w-0 flex-col gap-1" title={f.hint ?? undefined}>
            <span class="text-xs text-muted">{title(f.name)}</span>
            <One field={f} value={(draft.values[f.path] ?? [])[0] ?? { text: '' }} label={f.name} locked={false} bad={own.length > 0}
              onChange={(v) => onChange({ ...draft, values: { ...draft.values, [f.path]: [v] } })} />
            {own.map((p) => <ErrorText key={p.message}>{p.message}</ErrorText>)}
          </label>
        )
      })}
    </>
  )
}
