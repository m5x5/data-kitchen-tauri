import { describe, expect, it } from 'vitest'
import { monthGrid, onDay, parseLines, readCalendar, resolveZone, toInstant } from '../src/features/calendar/ics'

const cal = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', 'UID:u1', 'SUMMARY:E', ...e.split('\n'), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')
const range = [new Date('2026-01-01T00:00Z'), new Date('2028-01-01T00:00Z')] as const
const starts = (e: string, a: Date = range[0], b: Date = range[1]) => readCalendar(cal(e), a, b).map((x) => x.start.toISOString().slice(0, 16))

describe('reading events', () => {
  it('unfolds lines and reads quoted parameters', () => {
    expect(parseLines('SUM\r\n MARY;X="a:b;c":Va\r\n\tlue: 1')).toEqual([{ name: 'SUMMARY', params: { X: 'a:b;c' }, value: 'Value: 1' }])
  })
  it('reads text, link and end', () => {
    const [e] = readCalendar(cal('SUMMARY:x\nDTSTART:20260301T100000Z\nDURATION:PT1H30M\nLOCATION:Room\\, 1\nDESCRIPTION:Join\\nhttps://meet.example/a.'), ...range)
    expect([e.location, e.description, e.url, e.end.toISOString()]).toEqual(['Room, 1', 'Join\nhttps://meet.example/a.', 'https://meet.example/a', '2026-03-01T11:30:00.000Z'])
  })
  it('refuses other files', () => expect(() => readCalendar('<html>', ...range)).toThrow(/calendar/))
  it('ignores cancelled events, alarms and time zone blocks', () => {
    expect(readCalendar('BEGIN:VCALENDAR\nBEGIN:VTIMEZONE\nBEGIN:STANDARD\nDTSTART:20261025T010000\nEND:STANDARD\nEND:VTIMEZONE\nBEGIN:VEVENT\nDTSTART:20260301T100000Z\nBEGIN:VALARM\nSUMMARY:no\nEND:VALARM\nSUMMARY:yes\nEND:VEVENT\nEND:VCALENDAR', ...range).map((e) => e.title)).toEqual(['yes'])
    expect(starts('DTSTART:20260301T100000Z\nSTATUS:CANCELLED')).toEqual([])
  })
})

describe('time zones', () => {
  it('keeps the wall clock across the change to summer time', () => {
    expect(starts('DTSTART;TZID=Europe/Berlin:20260326T100000\nRRULE:FREQ=DAILY;COUNT=5')).toEqual(['2026-03-26T09:00', '2026-03-27T09:00', '2026-03-28T09:00', '2026-03-29T08:00', '2026-03-30T08:00'])
  })
  it('handles the skipped and the repeated hour', () => {
    expect(new Date(toInstant(Date.UTC(2026, 2, 29, 2, 30), 'Europe/Berlin')).toISOString()).toBe('2026-03-29T01:30:00.000Z')
    expect(new Date(toInstant(Date.UTC(2026, 2, 8, 2, 30), 'America/New_York')).toISOString()).toBe('2026-03-08T07:30:00.000Z')
    expect(new Date(toInstant(Date.UTC(2026, 9, 25, 2, 30), 'Europe/Berlin')).toISOString()).toMatch(/2026-10-25T0[01]:30/)
  })
  it('knows Windows and prefixed names, and marks unknown ones', () => {
    expect(resolveZone('W. Europe Standard Time')).toBe('Europe/Berlin')
    expect(resolveZone('/mozilla.org/20050126_1/America/New_York')).toBe('America/New_York')
    expect(readCalendar(cal('DTSTART;TZID=Moon Time:20260301T100000'), ...range)[0].partial).toBe(true)
  })
})

describe('recurring events', () => {
  it('weekly on several days, every second week', () => {
    expect(starts('DTSTART:20260302T100000Z\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5').map((s) => s.slice(5, 10))).toEqual(['03-02', '03-04', '03-16', '03-18', '03-30'])
  })
  it('monthly: second Tuesday, last Friday, last day, the 31st', () => {
    const d = (r: string, s: string) => starts(`DTSTART:${s}T100000Z\nRRULE:FREQ=MONTHLY;COUNT=3;${r}`).map((x) => x.slice(5, 10))
    expect(d('BYDAY=2TU', '20260310')).toEqual(['03-10', '04-14', '05-12'])
    expect(d('BYDAY=-1FR', '20260327')).toEqual(['03-27', '04-24', '05-29'])
    expect(d('BYMONTHDAY=-1', '20260131')).toEqual(['01-31', '02-28', '03-31'])
    expect(d('BYMONTHDAY=31', '20260131')).toEqual(['01-31', '03-31', '05-31'])
    expect(d('BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '20260130')).toEqual(['01-30', '02-27', '03-31'])
  })
  it('yearly, also on 29 February', () => {
    expect(starts('DTSTART;VALUE=DATE:20240229\nRRULE:FREQ=YEARLY', new Date('2024-01-01'), new Date('2030-01-01'))).toHaveLength(2)
    expect(starts('DTSTART:20261126T100000Z\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH').map((s) => s.slice(0, 10))).toEqual(['2026-11-26', '2027-11-25'])
  })
  it('ends with UNTIL, inclusive', () => {
    expect(starts('DTSTART:20260301T100000Z\nRRULE:FREQ=DAILY;UNTIL=20260303T100000Z')).toHaveLength(3)
    expect(starts('DTSTART:20260301T100000Z\nRRULE:FREQ=DAILY;UNTIL=20260303')).toHaveLength(3)
  })
  it('respects excluded, moved, cancelled and added dates', () => {
    const c = cal('DTSTART;TZID=Europe/Berlin:20260301T100000\nRRULE:FREQ=DAILY;COUNT=5\nEXDATE;TZID=Europe/Berlin:20260302T100000\nRDATE:20260310T090000Z', 'RECURRENCE-ID:20260303T090000Z\nDTSTART:20260303T150000Z\nSUMMARY:moved', 'RECURRENCE-ID:20260304T090000Z\nDTSTART:20260304T090000Z\nSTATUS:CANCELLED')
    expect(readCalendar(c, ...range).map((e) => e.start.toISOString().slice(5, 13))).toEqual(['03-01T09', '03-03T15', '03-05T09', '03-10T09'])
  })
  it('shows a rule it cannot read once, and says so', () => {
    const e = readCalendar(cal('DTSTART:20260301T100000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=20'), ...range)
    expect(e).toHaveLength(1)
    expect(e[0].partial).toBe(true)
  })
  it('an endless rule from long ago is quick', () => {
    const t = Date.now()
    expect(starts('DTSTART:19700101T100000Z\nRRULE:FREQ=DAILY', new Date('2026-12-01'), new Date('2026-12-08'))).toHaveLength(7)
    expect(Date.now() - t).toBeLessThan(500)
  })
})

describe('days', () => {
  it('all-day events cover their days, the end date excluded', () => {
    const [e] = readCalendar(cal('DTSTART;VALUE=DATE:20260301\nDTEND;VALUE=DATE:20260303'), ...range)
    expect([28, 1, 2, 3].map((d) => onDay(e, new Date(2026, d === 28 ? 1 : 2, d)))).toEqual([false, true, true, false])
  })
  it('an event of zero length is on its day', () => {
    const [e] = readCalendar(cal('DTSTART:20260301T000000'), ...range)
    expect(onDay(e, new Date(2026, 2, 1))).toBe(true)
    expect(onDay(e, new Date(2026, 1, 28))).toBe(false)
  })
  it('the month grid starts on Monday', () => {
    const g = monthGrid(2026, 10)
    expect([g.length, g[0].getDay(), g[0].getDate(), g[6].getDate()]).toEqual([42, 1, 26, 1])
  })
})
