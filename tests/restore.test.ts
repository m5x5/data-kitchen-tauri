import { describe, expect, it, vi } from 'vitest'
import { finishRestore, HAD_SESSION } from '../src/core/restore'

const mem = (had: boolean) => {
  const m = new Map<string, string>(had ? [[HAD_SESSION, '1']] : [])
  return { getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), m }
}
const fast = { wait: () => new Promise<void>((r) => setTimeout(r, 1)), warn: () => {} }

describe('finishRestore', () => {
  it('waits for a restore that outlasts solid-logic (no 5 s cut-off)', async () => {
    const restore = vi.fn(() => new Promise<void>((r) => setTimeout(r, 30)))
    expect(await finishRestore({ restore }, mem(true), { warn: () => {}, timeoutMs: 1000 })).toBe(true)
    expect(restore).toHaveBeenCalledOnce()
  })
  it('retries once after an aborted restore and keeps the session', async () => {
    const restore = vi.fn().mockRejectedValueOnce(new TypeError('Load failed')).mockResolvedValueOnce(undefined)
    const s = mem(true)
    expect(await finishRestore({ restore }, s, fast)).toBe(true)
    expect(restore).toHaveBeenCalledTimes(2)
    expect(s.m.get(HAD_SESSION)).toBe('1')
  })
  it('does not retry without an earlier session', async () => {
    const restore = vi.fn().mockRejectedValue(new Error('No session to restore.'))
    expect(await finishRestore({ restore }, mem(false), fast)).toBe(false)
    expect(restore).toHaveBeenCalledOnce()
  })
  it('gives up after two failures without logging out', async () => {
    const restore = vi.fn().mockRejectedValue(new Error('HTTP error! Status: 400'))
    const logout = vi.fn()
    const s = mem(true)
    expect(await finishRestore({ restore, logout } as any, s, fast)).toBe(false)
    expect(restore).toHaveBeenCalledTimes(2)
    expect(logout).not.toHaveBeenCalled()
    expect(s.m.has(HAD_SESSION)).toBe(false)
  })
  it('ignores sessions without restore()', async () => {
    expect(await finishRestore({}, mem(true), fast)).toBe(false)
  })
})
