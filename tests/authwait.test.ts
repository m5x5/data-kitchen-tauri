import { describe, expect, it, vi } from 'vitest'
import { waitWithSlowHint } from '../src/core/authwait'

describe('waitWithSlowHint', () => {
  it('says nothing when the login is quick', async () => {
    const onSlow = vi.fn()
    const w = waitWithSlowHint(Promise.resolve(1), { slowMs: 20, onSlow })
    expect(await w.result).toEqual({ outcome: 'done', value: 1 })
    await new Promise((r) => setTimeout(r, 40))
    expect(onSlow).not.toHaveBeenCalled()
  })
  it('shows the hint when it takes long, and lets the user stop waiting', async () => {
    const onSlow = vi.fn()
    const w = waitWithSlowHint(new Promise<number>(() => {}), { slowMs: 10, onSlow })
    await new Promise((r) => setTimeout(r, 30))
    expect(onSlow).toHaveBeenCalledOnce()
    w.cancel()
    expect(await w.result).toEqual({ outcome: 'cancelled' })
  })
  it('passes errors on', async () => {
    const w = waitWithSlowHint(Promise.reject(new Error('x')), { slowMs: 10, onSlow: () => {} })
    await expect(w.result).rejects.toThrow('x')
  })
})
