import { describe, expect, it } from 'vitest'
import { createMirror, toText, type LogLine } from '../src/features/log/mirror'

describe('window messages for the log file', () => {
  it('are sent in batches, with a limit that says what is missing', () => {
    const sent: LogLine[][] = []
    const due: (() => void)[] = []
    const add = createMirror((l) => sent.push(l), 3, (f) => due.push(f))
    for (let i = 0; i < 10; i++) add('error', ['no', i])
    expect([sent.length, due.length]).toEqual([0, 1])
    due[0]()
    expect(sent[0].map((l) => l.text)).toEqual(['no 0', 'no 1', 'no 2', '7 more messages left out'])
    add('warn', ['later'])
    due[1]()
    expect(sent[1]).toEqual([{ level: 'warn', text: 'later' }])
  })
  it('turn errors and objects into text, also circular ones', () => {
    const loop: any = {}; loop.me = loop
    expect(toText([new Error('boom')])).toMatch(/boom/)
    expect(toText(['a', { b: 1 }, undefined, loop])).toBe('a {"b":1} undefined [object Object]')
    expect(toText(['x'.repeat(9000)])).toHaveLength(4000)
  })
})
