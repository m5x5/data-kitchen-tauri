import { describe, expect, it } from 'vitest'
import { MAX_HISTORY, TabHistory } from '../src/core/history'

describe('TabHistory', () => {
  it('pushes, goes back and forward', () => {
    const h = new TabHistory()
    expect(h.current).toBe(null)
    expect(h.canBack).toBe(false)
    h.push('a'); h.push('b'); h.push('c')
    expect(h.current).toBe('c')
    expect(h.back()).toBe('b')
    expect(h.back()).toBe('a')
    expect(h.back()).toBe(null)
    expect(h.canForward).toBe(true)
    expect(h.forward()).toBe('b')
  })
  it('drops forward entries on a new visit', () => {
    const h = new TabHistory()
    h.push('a'); h.push('b'); h.push('c')
    h.back(); h.back()
    h.push('d')
    expect(h.entries).toEqual(['a', 'd'])
    expect(h.canForward).toBe(false)
  })
  it('ignores visiting the same page twice', () => {
    const h = new TabHistory()
    h.push('a'); h.push('a')
    expect(h.entries).toEqual(['a'])
  })
  it('replace keeps the position', () => {
    const h = new TabHistory()
    h.push('a'); h.push('b')
    h.replace('b/')
    expect(h.entries).toEqual(['a', 'b/'])
  })
  it('caps its length', () => {
    const h = new TabHistory()
    for (let i = 0; i < MAX_HISTORY + 20; i++) h.push('u' + i)
    expect(h.entries.length).toBe(MAX_HISTORY)
    expect(h.current).toBe('u' + (MAX_HISTORY + 19))
  })
  it('round-trips through a snapshot and repairs bad ones', () => {
    const h = new TabHistory()
    h.push('a'); h.push('b'); h.back()
    const h2 = new TabHistory(JSON.parse(JSON.stringify(h.snapshot())))
    expect(h2.current).toBe('a')
    expect(h2.canForward).toBe(true)
    const bad = new TabHistory({ entries: ['x', 5 as any, ''], index: 99 })
    expect(bad.entries).toEqual(['x'])
    expect(bad.current).toBe('x')
    expect(new TabHistory({ entries: [], index: 3 }).current).toBe(null)
  })
  it('go() jumps to a position', () => {
    const h = new TabHistory()
    h.push('a'); h.push('b'); h.push('c')
    expect(h.go(0)).toBe('a')
    expect(h.go(7)).toBe(null)
  })
})
