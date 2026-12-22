/**
 * iCalendar (RFC 5545) reader: events, time zones and recurring events.
 *
 * Not supported: rules with BYWEEKNO, BYYEARDAY or BYHOUR/BYMINUTE/BYSECOND, and rules repeating
 * more often than daily. Such an event appears once and is marked (`partial`).
 */
export interface CalendarEvent {
  id: string
  title: string
  start: Date
  /** Exclusive. */
  end: Date
  allDay: boolean
  location: string
  description: string
  url: string
  recurring: boolean
  /** The calendar has a repetition rule or time zone this app cannot read. */
  partial: boolean
}

/** Wall-clock time as if it were UTC, so that calendar arithmetic is free of clock changes. */
type Wall = number
interface Stamp { wall: Wall; zone: string | null; date: boolean; unknownZone?: boolean }
interface Prop { name: string; params: Record<string, string>; value: string }

const DAY = 86_400_000
const MAX_PERIODS = 40_000

export function parseLines(text: string): Prop[] {
  const out: Prop[] = []
  for (const line of text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    // Parameters may hold ":" and ";" inside quotes.
    const m = /^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^;:"]*)(?:,(?:"[^"]*"|[^;:",]*))*)*):(.*)$/.exec(line)
    if (!m) continue
    const params: Record<string, string> = {}
    for (const p of m[2].matchAll(/;([\w-]+)=("[^"]*"|[^;]*)/g)) params[p[1].toUpperCase()] = p[2].replace(/^"|"$/g, '')
    out.push({ name: m[1].toUpperCase(), params, value: m[3] })
  }
  return out
}
const unescape = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c)).trim()

// Outlook writes Windows names instead of IANA ones.
const WINDOWS: Record<string, string> = {
  'W. Europe Standard Time': 'Europe/Berlin', 'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw', 'Romance Standard Time': 'Europe/Paris', 'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest', 'E. Europe Standard Time': 'Europe/Chisinau', 'Russian Standard Time': 'Europe/Moscow', 'Turkey Standard Time': 'Europe/Istanbul',
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver', 'US Mountain Standard Time': 'America/Phoenix', 'Pacific Standard Time': 'America/Los_Angeles', 'Alaskan Standard Time': 'America/Anchorage', 'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax', 'E. South America Standard Time': 'America/Sao_Paulo',
  'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai', 'Singapore Standard Time': 'Asia/Singapore', 'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul', 'Israel Standard Time': 'Asia/Jerusalem', 'Arabian Standard Time': 'Asia/Dubai', 'AUS Eastern Standard Time': 'Australia/Sydney', 'New Zealand Standard Time': 'Pacific/Auckland',
}
const formats = new Map<string, Intl.DateTimeFormat | null>()
function formatOf(zone: string): Intl.DateTimeFormat | null {
  if (!formats.has(zone)) {
    try {
      formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }))
    } catch { formats.set(zone, null) }
  }
  return formats.get(zone)!
}
/** IANA name, or null. Also reads "/mozilla.org/20050126_1/Europe/Berlin". */
export function resolveZone(tzid: string): string | null {
  const t = tzid.trim()
  for (const z of [WINDOWS[t], t, /([A-Z][\w+-]+(?:\/[\w+-]+)+)$/.exec(t)?.[1]]) if (z && formatOf(z)) return z
  return null
}
function offset(at: number, zone: string): number {
  const p: Record<string, number> = {}
  for (const x of formatOf(zone)!.formatToParts(at)) p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
}
/** The moment a clock in `zone` shows `wall`. null: this Mac's zone. */
export function toInstant(wall: Wall, zone: string | null): number {
  if (zone === 'UTC') return wall
  if (zone === null) {
    const d = new Date(wall)
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime()
  }
  const first = wall - offset(wall, zone)
  const second = wall - offset(first, zone)
  // In the hour skipped in spring neither fits; RFC 5545 counts with the offset from before.
  return offset(second, zone) === wall - second ? second : Math.max(first, second)
}

function parseStamp(value: string, params: Record<string, string> = {}): Stamp | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim())
  if (!m) return null
  const date = !m[4]
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
  if (date) return { wall, zone: null, date }
  if (m[7]) return { wall, zone: 'UTC', date }
  if (!params.TZID) return { wall, zone: null, date }
  const zone = resolveZone(params.TZID)
  return { wall, zone, date, unknownZone: !zone }
}
function parseDuration(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim())
  if (!m) return 0
  const n = (i: number) => Number(m[i] ?? 0)
  return (m[1] ? -1 : 1) * (n(2) * 7 * DAY + n(3) * DAY + n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000)
}

// ---- recurrence ----

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
interface Rule { freq: string; interval: number; count: number; until: Stamp | null; byDay: { n: number; day: number }[]; byMonthDay: number[]; byMonth: number[]; bySetPos: number[]; weekStart: number }

/** null: a rule this reader does not support. */
export function parseRule(value: string): Rule | null {
  const r = Object.fromEntries(value.split(';').map((p) => p.split('=') as [string, string]).filter((p) => p[1] !== undefined).map(([k, v]) => [k.toUpperCase(), v.trim()]))
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.FREQ)) return null
  if (r.BYWEEKNO || r.BYYEARDAY || r.BYHOUR || r.BYMINUTE || r.BYSECOND) return null
  const nums = (v?: string) => (v ? v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0) : [])
  const byDay = (r.BYDAY ? r.BYDAY.split(',') : []).map((d) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d.trim())).map((m) => (m ? { n: Number(m[1] ?? 0), day: WEEKDAYS.indexOf(m[2]) } : null))
  if (byDay.includes(null)) return null
  const byMonth = nums(r.BYMONTH)
  // "The 20th Monday of the year" is not the same as in a month.
  if (r.FREQ === 'YEARLY' && byDay.length && !byMonth.length) return null
  return {
    freq: r.FREQ, interval: Math.max(1, Number(r.INTERVAL) || 1), count: Number(r.COUNT) || Infinity, until: r.UNTIL ? parseStamp(r.UNTIL) : null,
    byDay: byDay as Rule['byDay'], byMonthDay: nums(r.BYMONTHDAY), byMonth, bySetPos: nums(r.BYSETPOS), weekStart: Math.max(0, WEEKDAYS.indexOf(r.WKST ?? 'MO')),
  }
}

function monthDays(y: number, m: number, rule: Rule, startDay: number): Wall[] {
  const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const all = Array.from({ length: len }, (_, i) => i + 1)
  const weekday = (d: number) => new Date(Date.UTC(y, m, d)).getUTCDay()
  let days = !rule.byMonthDay.length && !rule.byDay.length ? all.filter((d) => d === startDay) : all
  if (rule.byMonthDay.length) days = days.filter((d) => rule.byMonthDay.some((n) => (n > 0 ? n === d : len + n + 1 === d)))
  if (rule.byDay.length) days = days.filter((d) => rule.byDay.some((b) => weekday(d) === b.day && (!b.n || (b.n > 0 ? Math.ceil(d / 7) === b.n : Math.ceil((len - d + 1) / 7) === -b.n))))
  return days.map((d) => Date.UTC(y, m, d))
}

/** Wall-clock starts, in order, beginning with DTSTART itself. */
export function* occurrences(rule: Rule, start: Wall): Generator<Wall> {
  const s = new Date(start)
  const [y, m, d] = [s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()]
  const day0 = Date.UTC(y, m, d)
  const time = start - day0
  const inMonth = (w: Wall) => !rule.byMonth.length || rule.byMonth.includes(new Date(w).getUTCMonth() + 1)
  yield start
  for (let i = 0; i < MAX_PERIODS; i++) {
    let set: Wall[]
    if (rule.freq === 'DAILY') {
      const w = day0 + i * rule.interval * DAY
      const x = new Date(w)
      const len = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate()
      const ok = (!rule.byDay.length || rule.byDay.some((b) => b.day === x.getUTCDay())) && (!rule.byMonthDay.length || rule.byMonthDay.some((n) => (n > 0 ? n : len + n + 1) === x.getUTCDate()))
      set = ok ? [w] : []
    } else if (rule.freq === 'WEEKLY') {
      const week = day0 - ((s.getUTCDay() - rule.weekStart + 7) % 7) * DAY + i * rule.interval * 7 * DAY
      const days = rule.byDay.length ? rule.byDay.map((b) => b.day) : [s.getUTCDay()]
      set = days.map((x) => week + ((x - rule.weekStart + 7) % 7) * DAY).sort((a, b) => a - b)
    } else if (rule.freq === 'MONTHLY') {
      const x = new Date(Date.UTC(y, m + i * rule.interval, 1))
      set = monthDays(x.getUTCFullYear(), x.getUTCMonth(), rule, d)
    } else {
      const months = rule.byMonth.length ? [...rule.byMonth].sort((a, b) => a - b).map((n) => n - 1) : [m]
      set = months.flatMap((mo) => monthDays(y + i * rule.interval, mo, rule, d))
    }
    set = [...new Set(set.filter(inMonth))]
    if (rule.bySetPos.length) set = set.filter((_, k) => rule.bySetPos.includes(k + 1) || rule.bySetPos.includes(k - set.length))
    for (const w of set) if (w + time > start) yield w + time
  }
}

// ---- events ----

function meetingUrl(url: string, location: string, description: string): string {
  for (const t of [url, location, description]) {
    const m = /https?:\/\/[^\s<>"')\]]+/.exec(t)
    if (m) return m[0].replace(/[.,;]+$/, '')
  }
  return ''
}

/** All events that touch [from, to), sorted by start. */
export function readCalendar(text: string, from: Date, to: Date): CalendarEvent[] {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('This address does not lead to a calendar (.ics).')
  const blocks: Prop[][] = []
  const stack: string[] = []
  for (const p of parseLines(text)) {
    if (p.name === 'BEGIN') { stack.push(p.value.trim().toUpperCase()); if (p.value.trim().toUpperCase() === 'VEVENT') blocks.push([]) }
    else if (p.name === 'END') stack.pop()
    else if (stack[stack.length - 1] === 'VEVENT') blocks[blocks.length - 1].push(p)
  }
  const get = (b: Prop[], n: string) => b.find((p) => p.name === n)
  const stampsOf = (b: Prop[], n: string) => b.filter((p) => p.name === n).flatMap((p) => p.value.split(',').map((v) => parseStamp(v.split('/')[0], p.params))).filter((s): s is Stamp => !!s)
  const at = (s: Stamp) => toInstant(s.wall, s.zone)

  // Changed or cancelled single dates of a series: uid → original moments.
  const replaced = new Map<string, Set<number>>()
  for (const b of blocks) {
    const id = stampsOf(b, 'RECURRENCE-ID')[0]
    if (!id) continue
    const uid = get(b, 'UID')?.value ?? ''
    replaced.set(uid, (replaced.get(uid) ?? new Set()).add(at(id)))
  }

  const out: CalendarEvent[] = []
  for (const b of blocks) {
    const start = stampsOf(b, 'DTSTART')[0]
    if (!start || get(b, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') continue
    const uid = get(b, 'UID')?.value ?? ''
    const endStamp = stampsOf(b, 'DTEND')[0]
    const duration = get(b, 'DURATION')
    const nominal = duration ? parseDuration(duration.value) : 0
    const text = (n: string) => unescape(get(b, n)?.value ?? '')
    const [location, description] = [text('LOCATION'), text('DESCRIPTION')]
    const isOverride = !!get(b, 'RECURRENCE-ID')
    const ruleProp = isOverride ? undefined : get(b, 'RRULE')
    const rule = ruleProp ? parseRule(ruleProp.value) : null
    const base = {
      title: text('SUMMARY') || 'Untitled event', allDay: start.date, location, description, url: meetingUrl(text('URL') || text('X-GOOGLE-CONFERENCE'), location, description),
      recurring: !!ruleProp || isOverride, partial: (!!ruleProp && !rule) || !!start.unknownZone,
    }
    const skip = new Set([...stampsOf(b, 'EXDATE').map(at), ...(isOverride ? [] : replaced.get(uid) ?? [])])
    const length = endStamp ? (start.date ? endStamp.wall - start.wall : at(endStamp) - at(start)) : nominal || (start.date ? DAY : 0)
    const done = new Set<number>()
    const add = (wall: Wall, zone: string | null) => {
      const s = toInstant(wall, zone)
      if (skip.has(s) || done.has(s)) return
      // All-day events end at midnight on the wall, also when the clocks change in between.
      const e = start.date ? toInstant(wall + Math.max(DAY, length), null) : s + Math.max(0, length)
      if (s >= to.getTime() || (e <= from.getTime() && !(e === s && s >= from.getTime()))) return
      done.add(s)
      out.push({ ...base, id: `${uid}@${s}`, start: new Date(s), end: new Date(e) })
    }
    if (rule) {
      let n = 0
      for (const w of occurrences(rule, start.wall)) {
        if (++n > rule.count) break
        const i = toInstant(w, start.zone)
        if (rule.until && (rule.until.zone === 'UTC' && !start.date ? i > rule.until.wall : w > rule.until.wall + (rule.until.date ? DAY - 1 : 0))) break
        if (i >= to.getTime()) break
        add(w, start.zone)
      }
    } else add(start.wall, start.zone)
    if (!isOverride) for (const r of stampsOf(b, 'RDATE')) add(r.wall, r.zone)
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || Number(b.allDay) - Number(a.allDay))
}

/** Does the event touch this local day? */
export function onDay(e: CalendarEvent, day: Date): boolean {
  const a = new Date(day.getFullYear(), day.getMonth(), day.getDate())
  const b = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  return e.start < b && (e.end > a || (e.end.getTime() === e.start.getTime() && e.start >= a))
}

/** Six weeks around a month, Monday first. */
export function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1)
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - ((first.getDay() + 6) % 7) + i))
}
