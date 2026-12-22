/**
 * Icons of menu entries. Pictures of web apps are fetched once by the Rust side (no cookies, no
 * login), scaled down and kept on this Mac; until then, or with that switched off, a letter shows.
 */
import { useEffect, useReducer } from 'preact/hooks'
import {
  ALargeSmall, BookUser, CalendarDays, CircleHelp, FileText, ListTodo, LogIn, Menu as MenuIcon, MessageSquare,
  Moon, NotebookPen, Package, Puzzle, RotateCw, Users, Database, type LucideIcon,
} from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { cn } from '../../ui/kit'
import { feature } from '../registry'
import { shippedEntries } from './files-catalog'
import type { Entry } from './model'
import { targetOf } from './run'
import { plugins } from './state'
import { macStorage } from './storage'

const DAY = 86_400_000
interface Cached { data: string; at: number }
let cache: Record<string, Cached> | null = null
let loading: Promise<void> | null = null
const waiting = new Set<string>()
const subs = new Set<() => void>()
let active = 0
const queue: string[] = []
let saveTimer: ReturnType<typeof setTimeout> | undefined

function loadCache(): Promise<void> {
  loading ??= macStorage.read('icons.json').then((t) => { cache = t ? JSON.parse(t) : {} }).catch(() => { cache = {} }).then(() => subs.forEach((f) => f()))
  return loading
}

async function shrink(type: string, base64: string): Promise<string> {
  const src = `data:${type};base64,${base64}`
  const img = new Image()
  img.src = src
  await img.decode()
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const scale = Math.min(64 / (img.naturalWidth || 64), 64 / (img.naturalHeight || 64))
  const w = (img.naturalWidth || 64) * scale
  const h = (img.naturalHeight || 64) * scale
  c.getContext('2d')!.drawImage(img, (64 - w) / 2, (64 - h) / 2, w, h)
  return c.toDataURL('image/png')
}

function pump(): void {
  while (active < 4 && queue.length) {
    const url = queue.shift()!
    active++
    backend.proxyFetch(url, 'GET', 'image/*')
      .then(async (r) => {
        const type = r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1].split(';')[0].trim() ?? ''
        const image = /^image\/[a-z0-9.+-]+$/i.test(type) ? type : /\.ico$/i.test(new URL(url).pathname) ? 'image/x-icon' : ''
        if (r.status !== 200 || !image) throw new Error(`${r.status} ${type}`)
        return shrink(image, r.bodyBase64)
      })
      .catch(() => '') // remembered as "none" for a week
      .then((data) => {
        cache![url] = { data, at: Date.now() }
        active--
        waiting.delete(url)
        subs.forEach((f) => f())
        clearTimeout(saveTimer)
        saveTimer = setTimeout(() => void macStorage.write('icons.json', JSON.stringify(cache)).catch(() => {}), 1000)
        pump()
      })
  }
}

function picture(url: string): string | null {
  if (!cache) { void loadCache(); return null }
  const c = cache[url]
  if (c && (c.data || Date.now() - c.at < 7 * DAY)) return c.data || null
  if (inTauri && plugins.prefs.icons && !waiting.has(url)) {
    waiting.add(url)
    queue.push(url)
    // Not during render.
    setTimeout(pump, 0)
  }
  return c?.data || null
}

const SOLIDOS: Record<string, LucideIcon> = { contacts: BookUser, chat: MessageSquare, meetings: Users, notes: NotebookPen, tasks: ListTodo }
const COMMAND: Record<string, LucideIcon> = { toggleTheme: Moon, cycleFontSize: ALargeSmall, restartApp: RotateCw }
const PAGES: Record<string, LucideIcon> = { dokieli: FileText, calendar: CalendarDays, help: CircleHelp, customize: Puzzle }
export const solidosIcon = (app: string): LucideIcon => SOLIDOS[app] ?? Database

/** The app's own icon for its own parts, unless the user chose another one. */
function builtinIcon(e: Entry): LucideIcon | null {
  if (e.kind === 'menu') return MenuIcon
  if (e.kind === 'link') return null
  const original = shippedEntries().get(e.iri)
  if (original && original.icon !== e.icon) return null
  const t = targetOf(e)
  if (t.do === 'command') return COMMAND[t.key]
  if (t.do === 'solidos') return solidosIcon(t.app)
  if (t.do === 'login') return LogIn
  if (t.do === 'page') {
    const id = t.uri.startsWith('kitchen:') ? t.uri.slice(8) : ''
    return feature(id)?.icon ?? PAGES[id] ?? Database
  }
  return e.icon && !/^(https?:|\/)/.test(e.icon) ? null : Package
}

export function EntryIcon({ entry, size = 18, class: c }: { entry: Entry; size?: number; class?: string }) {
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => { const f = () => force(0); subs.add(f); return () => { subs.delete(f) } }, [])
  const Icon = builtinIcon(entry)
  const box = { width: `${size}px`, height: `${size}px` }
  if (Icon) return <Icon size={size} class={cn('shrink-0 text-muted', c)} aria-hidden="true" />
  const icon = entry.icon ?? ''
  if (/^https?:/.test(icon)) {
    const data = picture(icon)
    if (data) return <img src={data} alt="" style={box} class={cn('shrink-0 rounded-[4px] object-contain', c)} draggable={false} />
  } else if (icon && !icon.startsWith('/') && [...icon].length <= 4) {
    return <span aria-hidden="true" style={{ ...box, fontSize: `${Math.round(size * 0.85)}px`, lineHeight: `${size}px` }} class={cn('shrink-0 text-center', c)}>{icon}</span>
  }
  return (
    <span aria-hidden="true" style={{ ...box, fontSize: `${Math.round(size * 0.6)}px` }} class={cn('grid shrink-0 place-items-center rounded-[5px] bg-accent-soft font-semibold text-accent', c)}>
      {([...entry.label.replace(/[^\p{L}\p{N}]/gu, '')][0] ?? '?').toUpperCase()}
    </span>
  )
}
