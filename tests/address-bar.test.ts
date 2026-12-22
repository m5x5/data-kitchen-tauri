import { afterEach, describe, expect, it, vi } from 'vitest'
import { blurReset } from '../src/ui/addressSync'

describe('address bar after Enter', () => {
  afterEach(() => vi.useRealTimers())
  it('shows the new address, not the one from the moment focus was lost', () => {
    vi.useFakeTimers()
    let address = 'https://old.example/'
    let value = 'https://new.example/'
    let focused = false
    const onBlur = blurReset(() => address, (v) => { value = v }, () => focused)
    onBlur() // Enter blurs the bar …
    address = 'https://new.example/' // … then the tab moves
    vi.advanceTimersByTime(150)
    expect(value).toBe('https://new.example/')
  })
  it('leaves the text alone if the bar has focus again', () => {
    vi.useFakeTimers()
    let value = 'typing'
    let focused = false
    const onBlur = blurReset(() => 'https://x.example/', (v) => { value = v }, () => focused)
    onBlur()
    focused = true
    vi.advanceTimersByTime(150)
    expect(value).toBe('typing')
  })
})
