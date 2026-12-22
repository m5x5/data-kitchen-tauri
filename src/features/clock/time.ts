import { useEffect, useState } from 'preact/hooks'

/** The current time, updated exactly when the second (or minute) changes. */
export function useNow(every: 'second' | 'minute' = 'second'): Date {
  const [now, set] = useState(() => new Date())
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const ms = every === 'second' ? 1000 : 60_000
    const tick = () => { set(new Date()); t = setTimeout(tick, ms - (Date.now() % ms) + 5) }
    t = setTimeout(tick, ms - (Date.now() % ms) + 5)
    return () => clearTimeout(t)
  }, [every])
  return now
}

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export const timeIn = (d: Date, zone?: string, seconds = false) => d.toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' as const } : {}) })
export const dateIn = (d: Date, zone?: string) => d.toLocaleDateString('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short' })

/** Minutes a zone is ahead of UTC at this moment. */
export function offsetMinutes(d: Date, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(d).map((x) => [x.type, Number(x.value)]))
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(d.getTime() / 1000) * 1000) / 60_000)
}
export function offsetText(min: number): string {
  if (!min) return 'UTC'
  const a = Math.abs(min)
  return `UTC${min < 0 ? '−' : '+'}${Math.floor(a / 60)}${a % 60 ? ':' + String(a % 60).padStart(2, '0') : ''}`
}
export const zoneName = (z: string) => z.split('/').pop()!.replace(/_/g, ' ')
export const allZones = (): string[] => (Intl as any).supportedValuesOf?.('timeZone') ?? []
export const findZones = (q: string, zones = allZones()) => {
  const t = q.trim().toLowerCase().replace(/\s+/g, '_')
  return t ? zones.filter((z) => z.toLowerCase().includes(t)).slice(0, 8) : []
}
