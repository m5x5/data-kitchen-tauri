import { describe, expect, it } from 'vitest'
import { Queue } from '../src/features/media/queue'
import { Slots } from '../src/features/media/slots'

const items = (s: string) => s.split('').map((key) => ({ key }))
const order = (q: Queue<{ key: string }>) => q.upcoming.map((i) => i.key).join('')

describe('the play queue', () => {
  it('plays in order and stops at the end', () => {
    const q = new Queue(); q.set(items('abc'), 1)
    expect(q.current!.key).toBe('b')
    expect(q.next()!.key).toBe('c')
    expect(q.next()).toBeUndefined()
    expect(q.current!.key).toBe('c')
    expect([q.prev()!.key, q.prev()!.key, q.prev()]).toEqual(['b', 'a', undefined])
  })
  it('appends without duplicates and starts an empty queue', () => {
    const q = new Queue()
    expect(q.add(items('aab'))).toBe(2)
    expect(q.current!.key).toBe('a')
    expect(q.add(items('bc'))).toBe(1)
    expect(order(q)).toBe('abc')
  })
  it('shuffles everything once, keeps the current item, and goes back to the original order', () => {
    let s = 1
    const q = new Queue<{ key: string }>(() => { s = (s * 16807) % 2147483647; return s / 2147483647 })
    q.set(items('abcdefgh'), 3)
    q.setShuffle(true)
    expect(q.current!.key).toBe('d')
    expect(order(q)).not.toBe('dabcefgh')
    expect(order(q).split('').sort().join('')).toBe('abcdefgh')
    q.next(); const cur = q.current!.key
    q.setShuffle(false)
    expect([order(q), q.current!.key]).toEqual(['abcdefgh', cur])
  })
  it('keeps the right item when others are removed', () => {
    const q = new Queue(); q.set(items('abcd'), 2)
    expect(q.removeAt(0)).toBe(false)
    expect(q.current!.key).toBe('c')
    expect(q.removeAt(1)).toBe(true)
    expect(q.current!.key).toBe('d')
    expect(q.removeAt(1)).toBe(true)
    expect(q.current!.key).toBe('b')
    q.removeAt(0)
    expect([q.current, q.hasNext, q.hasPrev, q.position]).toEqual([undefined, false, false, -1])
    expect(q.removeAt(0)).toBe(false)
  })
  it('clears and jumps', () => {
    const q = new Queue(); q.set(items('abc'))
    expect(q.jump(2)!.key).toBe('c')
    expect(q.jump(9)).toBeUndefined()
    q.clear()
    expect([q.current, q.items.length]).toEqual([undefined, 0])
  })
})

describe('cover slots', () => {
  it('runs a few at once, in order, and forgets what is no longer wanted', () => {
    const s = new Slots(2)
    const log: string[] = []
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => s.take(() => log.push(x)))
    expect(log.join('')).toBe('ab')
    c()
    a(); a()
    expect(log.join('')).toBe('abd')
    b(); d(); s.take(() => log.push('e')); s.take(() => log.push('f')); s.take(() => log.push('g'))
    expect(log.join('')).toBe('abdef')
  })
})
