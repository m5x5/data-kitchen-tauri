/**
 * Shared UI components (shadcn style, Tailwind utilities on the tokens in styles.css).
 * Features build their UI from these instead of one-off styles.
 */
import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { X } from 'lucide-preact'

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

const ring = 'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'

// ---------- Button ----------
type Variant = 'default' | 'primary' | 'ghost' | 'danger'
type Size = 'sm' | 'md' | 'toolbar' | 'icon' | 'icon-sm'
const VARIANT: Record<Variant, string> = {
  default: 'border border-border bg-bg text-fg enabled:hover:bg-hover',
  primary: 'border border-accent bg-accent text-accent-fg enabled:hover:brightness-110',
  ghost: 'text-fg enabled:hover:bg-hover enabled:active:bg-active',
  danger: 'text-fg enabled:hover:bg-hover enabled:hover:text-bad',
}
const SIZE: Record<Size, string> = {
  sm: 'h-6 gap-1.5 rounded-md px-2 text-sm',
  md: 'h-7.5 gap-1.5 rounded-[7px] px-3 text-base font-medium',
  toolbar: 'h-7 gap-1.5 rounded-[7px] px-3 text-base font-medium',
  icon: 'size-7.5 justify-center rounded-[7px]',
  'icon-sm': 'size-6.5 justify-center rounded-md',
}
export type ButtonProps = JSX.HTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; disabled?: boolean; type?: 'button' | 'submit' }
export function Button({ variant = 'default', size = 'md', class: c, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      class={cn('inline-flex shrink-0 items-center whitespace-nowrap select-none disabled:opacity-45', ring, VARIANT[variant], SIZE[size], c as string)}
      {...rest}
    />
  )
}
/** Square icon button with an accessible label. */
export function IconButton({ label, size = 'icon', variant = 'ghost', ...rest }: ButtonProps & { label: string }) {
  return <Button aria-label={label} title={(rest.title as string) ?? label} size={size} variant={variant} {...rest} />
}
/** Rounded "pill" control for the toolbar (status, account). */
export function Pill({ class: c, ...rest }: JSX.HTMLAttributes<HTMLButtonElement>) {
  return <button type="button" class={cn('inline-flex h-7 max-w-55 items-center gap-1.5 rounded-full border border-border bg-bg px-2.5 text-sm enabled:hover:bg-hover', ring, c as string)} {...rest} />
}

// ---------- form controls ----------
const field = 'rounded-[7px] border border-border bg-input text-fg placeholder:text-muted focus:border-accent focus:outline-none focus:ring-3 focus:ring-ring'
export interface SaveProps {
  /**
   * The field saves by itself: on Enter (one-line fields) and when it loses the focus, never while
   * typing. Escape restores the saved value. The text arrives trimmed.
   */
  onSave?: (text: string) => void
  /** Why this text cannot be saved. It then stays in the field with the reason below it. */
  check?: (text: string) => string | null
}
/** `onChange` is not offered: with preact/compat loaded it fires on every key, without it on blur. */
type FieldProps<E extends HTMLElement> = Omit<JSX.HTMLAttributes<E>, 'onChange'> & SaveProps & { mono?: boolean; placeholder?: string; id?: string }

function useSaved({ value, onSave, check }: SaveProps & { value?: string | number }, oneLine: boolean) {
  const saved = String(value ?? '')
  const draft = useRef<string | null>(null)
  const [, redraw] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const show = (text: string | null, why: string | null = null) => { draft.current = text; setError(why); redraw((n) => n + 1) }
  const save = () => {
    if (draft.current === null) return
    const text = draft.current.trim()
    if (text === saved) return show(null)
    const why = check?.(text) ?? null
    if (why) return show(draft.current, why)
    show(null)
    onSave?.(text)
  }
  // Closing the page removes the field without a blur event.
  const latest = useRef(save)
  latest.current = save
  useEffect(() => () => latest.current(), [])
  if (!onSave) return null
  return {
    error,
    props: {
      value: draft.current ?? saved,
      'aria-invalid': error ? true : undefined,
      onInput: (e: Event) => show((e.target as HTMLInputElement).value),
      onBlur: save,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.isComposing) return
        if (e.key === 'Enter' && oneLine) { e.preventDefault(); save() }
        if (e.key === 'Escape' && draft.current !== null) { e.preventDefault(); e.stopPropagation(); show(null) }
      },
    },
  }
}

export function Input({ class: c, mono, onSave, check, ...rest }: FieldProps<HTMLInputElement> & { value?: string | number; type?: string; min?: number; max?: number }) {
  const own = useSaved({ value: rest.value, onSave, check }, true)
  const input = <input class={cn('h-8 min-w-0 px-2.5', field, mono ? 'font-mono text-[12px]' : 'text-base', own?.error && 'border-bad', c as string)} spellcheck={false} {...rest} {...own?.props} />
  return own ? <>{input}{own.error && <ErrorText>{own.error}</ErrorText>}</> : input
}
export function Textarea({ class: c, mono = true, onSave, check, ...rest }: FieldProps<HTMLTextAreaElement> & { rows?: number; value?: string }) {
  const own = useSaved({ value: rest.value, onSave, check }, false)
  const area = <textarea class={cn('w-full resize-y px-2.5 py-2', field, mono ? 'font-mono text-[12px]' : 'text-base', own?.error && 'border-bad', c as string)} spellcheck={false} {...rest} {...own?.props} />
  return own ? <>{area}{own.error && <ErrorText>{own.error}</ErrorText>}</> : area
}
export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: string; id?: string }) {
  return (
    <label class="my-2.5 flex items-center gap-2.5 text-base">
      <input type="checkbox" role="switch" id={props.id} class="peer sr-only" checked={props.checked} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />
      <span
        aria-hidden="true"
        class="relative h-5 w-8.5 shrink-0 rounded-full bg-border transition-colors peer-checked:bg-accent peer-focus-visible:ring-3 peer-focus-visible:ring-ring after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-3.5"
      />
      <span>{props.label}</span>
    </label>
  )
}
export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" class="inline-flex w-max gap-0.5 rounded-lg border border-border bg-bg p-0.5">
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          class={cn('h-6.5 rounded-md px-3 text-base', ring, props.value === o.value ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-hover')}
          onClick={() => props.onChange(o.value)}
        >{o.label}</button>
      ))}
    </div>
  )
}
export function Field(props: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <label class="my-3 flex flex-col gap-1.5">
      <span class="text-base font-medium">{props.label}</span>
      {props.children}
      {props.hint && <span class="text-xs text-muted">{props.hint}</span>}
    </label>
  )
}

// ---------- status ----------
export type DotState = 'running' | 'starting' | 'stopping' | 'stopped' | 'failed' | 'unavailable'
export function Dot({ state }: { state: DotState }) {
  return (
    <span
      data-state={state}
      class={cn(
        'inline-block size-2 shrink-0 rounded-full',
        state === 'running' && 'bg-ok shadow-[0_0_0_3px_color-mix(in_srgb,var(--dk-ok)_20%,transparent)]',
        (state === 'starting' || state === 'stopping') && 'animate-pulse-dot bg-warn',
        state === 'failed' && 'bg-bad',
        (state === 'stopped' || state === 'unavailable') && 'bg-muted',
      )}
    />
  )
}
export function Badge({ tone = 'accent', children }: { tone?: 'accent' | 'ok'; children: ComponentChildren }) {
  return <span class={cn('rounded-full px-1.5 py-px text-2xs whitespace-nowrap', tone === 'ok' ? 'bg-ok/15 text-ok' : 'bg-accent-soft text-accent')}>{children}</span>
}
export function Banner({ tone, icon, children, actions }: { tone: 'error' | 'warn' | 'info'; icon: ComponentChildren; children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <div
      role={tone === 'info' ? undefined : 'alert'}
      class={cn(
        'flex items-center gap-2 border-b border-border px-3.5 py-1.75 text-base',
        tone === 'error' && 'bg-[color-mix(in_srgb,var(--dk-bad)_10%,var(--dk-bg))] [&>svg]:text-bad',
        tone === 'warn' && 'bg-[color-mix(in_srgb,var(--dk-warn)_14%,var(--dk-bg))] [&>svg]:text-warn',
        tone === 'info' && 'bg-accent-soft',
      )}
    >
      {icon}
      <span class="flex-1 [&_code]:font-mono [&_code]:text-[12px]">{children}</span>
      {actions}
    </div>
  )
}

// ---------- overlays ----------
function useEscape(onClose: () => void) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
}
/** Modal dialog with a backdrop; closes on Escape and on a click outside. */
export function Dialog(props: { title: string; icon?: ComponentChildren; onClose: () => void; children: ComponentChildren; id?: string; class?: string }) {
  useEscape(props.onClose)
  const titleId = (props.id ?? 'dk-dialog') + '-title'
  return (
    <div class="fixed inset-0 z-60 grid place-items-start justify-center bg-black/30 pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} id={props.id} class={cn('w-130 max-w-[calc(100vw-40px)] rounded-2xl border border-border bg-bg px-5 py-4.5 shadow-pop select-text', props.class)}>
        <header class="mb-2 flex items-center gap-2">
          {props.icon}
          <h2 id={titleId} class="flex-1 text-[16px] font-semibold">{props.title}</h2>
          <IconButton label="Close" onClick={props.onClose}><X size={16} /></IconButton>
        </header>
        {props.children}
      </div>
    </div>
  )
}
/** Panel anchored under the toolbar (pod status, account). `dk-popover` marks it for outside-click handling. */
export function Popover(props: { title: ComponentChildren; icon?: ComponentChildren; label: string; onClose: () => void; children: ComponentChildren; class?: string }) {
  useEscape(props.onClose)
  return (
    <div role="dialog" aria-label={props.label} class={cn('dk-popover fixed top-[86px] right-3 z-50 max-h-[calc(100vh-110px)] w-95 overflow-auto rounded-xl border border-border bg-bg px-4 py-3.5 shadow-pop select-text', props.class)}>
      <header class="mb-2 flex items-center gap-2">
        {props.icon}
        <h3 class="flex-1 text-[14px] font-semibold">{props.title}</h3>
        <IconButton label="Close" size="icon-sm" onClick={props.onClose}><X size={15} /></IconButton>
      </header>
      {props.children}
    </div>
  )
}
export function Menu({ children }: { children: ComponentChildren }) {
  return <div role="menu" class="mt-2 flex flex-col">{children}</div>
}
export function MenuItem({ icon, children, ...rest }: JSX.HTMLAttributes<HTMLButtonElement> & { icon?: ComponentChildren }) {
  return <button type="button" role="menuitem" class={cn('flex items-center gap-2 rounded-md px-2 py-1.75 text-left text-base hover:bg-hover', ring)} {...rest}>{icon}{children}</button>
}
/** One tab of a tab strip (the browser tabs use this). */
export function Tab(props: JSX.HTMLAttributes<HTMLDivElement> & { active: boolean }) {
  const { active, class: c, ...rest } = props
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={0}
      class={cn(
        'group relative flex h-7.5 max-w-55 min-w-16 flex-[0_1_200px] items-center gap-1.5 rounded-t-lg pr-1.5 pl-3 select-none',
        active ? 'z-1 -mb-px h-[31px] bg-chrome-2 text-fg shadow-[inset_0_-1px_0_var(--dk-chrome-2),1px_0_0_var(--dk-border),-1px_0_0_var(--dk-border),0_-1px_0_var(--dk-border)]' : 'text-muted hover:bg-hover hover:text-fg',
        ring, c as string,
      )}
      {...rest}
    />
  )
}

// ---------- page building blocks ----------
export function Page({ children, class: c }: { children: ComponentChildren; class?: string }) {
  return <div class={cn('mx-auto my-6 max-w-220 text-[14px]/[1.55]', c)}>{children}</div>
}
export function PageTitle({ children }: { children: ComponentChildren }) {
  return <h1 class="mb-1.5 flex items-center gap-2.5 text-[26px] font-[650] tracking-tight">{children}</h1>
}
export function H2({ children }: { children: ComponentChildren }) {
  return <h2 class="mt-6 mb-2 flex items-center gap-2 text-[15px] font-semibold">{children}</h2>
}
export function Section({ title, icon, id, children }: { title: string; icon?: ComponentChildren; id?: string; children: ComponentChildren }) {
  return (
    <section id={id} class="my-4 rounded-xl border border-border bg-chrome-2 px-4.5 pt-1 pb-4">
      <h2 class="mt-3.5 mb-2 flex items-center gap-2 text-[15px] font-semibold">{icon}{title}</h2>
      {children}
    </section>
  )
}
export function Card({ icon, title, sub, ...rest }: JSX.HTMLAttributes<HTMLButtonElement> & { icon: ComponentChildren; title: string; sub: string; disabled?: boolean }) {
  return (
    <button type="button" class={cn('flex min-w-0 flex-col items-start gap-1 rounded-xl border border-border bg-chrome-2 p-4 text-left enabled:hover:border-accent disabled:opacity-55 [&>svg]:mb-1 [&>svg]:text-accent', ring)} {...rest}>
      {icon}
      <b class="text-[14px] font-semibold">{title}</b>
      <span class="max-w-full truncate text-sm text-muted">{sub}</span>
    </button>
  )
}
export function LinkButton({ class: c, ...rest }: JSX.HTMLAttributes<HTMLButtonElement>) {
  return <button type="button" class={cn('cursor-pointer text-left text-accent [overflow-wrap:anywhere] hover:underline', ring, c as string)} {...rest} />
}
export function Code({ children }: { children: ComponentChildren }) {
  return <code class="rounded bg-chrome px-1.25 py-px font-mono text-[12.5px]">{children}</code>
}
export function Pre({ children }: { children: ComponentChildren }) {
  return <pre class="max-h-60 overflow-auto rounded-lg border border-border bg-chrome p-2 font-mono text-[11px]/[1.45] whitespace-pre-wrap">{children}</pre>
}
export function Muted({ children, class: c }: { children: ComponentChildren; class?: string }) {
  return <p class={cn('text-muted', c)}>{children}</p>
}
export function ErrorText({ children }: { children: ComponentChildren }) {
  return <p role="alert" class="flex items-start bg-transparent gap-1.5 text-sm [overflow-wrap:anywhere] text-bad">{children}</p>
}
export function Spinner({ size = 14 }: { size?: number }) {
  return <svg class="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>
}
