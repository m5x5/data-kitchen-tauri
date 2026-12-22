/** The same checks with and without preact/compat, which rewrites change and blur events (fields-plain, fields-compat). */
import { h, options, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAddress, checkEachLine, checkHome, checkPort, checkWebAddress, optional } from '../src/core/check'
import { Input, Textarea } from '../src/ui/kit'

export function fieldTests(compat: boolean) {
  const host = document.body.appendChild(document.createElement('div'))
  let saved: string[] = []
  let outside: string[] = []
  const Form = (p: { value: string; check?: (t: string) => string | null; area?: boolean }) => {
    const [v, set] = useState(p.value)
    return h((p.area ? Textarea : Input) as any, { value: v, check: p.check, onSave: (t: string) => { saved.push(t); set(t) } } as any)
  }
  const show = (p: any) => act(() => render(h(Form, p), host))
  const el = () => host.querySelector('input, textarea') as HTMLInputElement
  /** Like a person: one input event per key. */
  const type = async (text: string) => {
    el().focus()
    for (let i = 0; i <= text.length; i++) await act(() => { el().value = text.slice(0, i); el().dispatchEvent(new Event('input', { bubbles: true })) })
  }
  const key = (k: string, init: KeyboardEventInit = {}) => act(() => { el().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })) })
  const blur = () => act(() => { el().blur() })
  document.addEventListener('keydown', (e) => outside.push(e.key))
  afterEach(() => { render(null, host); saved = []; outside = [] })

  describe(`fields that save by themselves (${compat ? 'with' : 'without'} preact/compat)`, () => {
    it('runs in the setting it claims', async () => {
      const seen: string[] = []
      await act(() => render(h('input', { onChange: () => seen.push('x') } as any), host))
      el().dispatchEvent(new Event('input', { bubbles: true }))
      expect(seen.length).toBe(compat ? 1 : 0)
      expect(typeof options.vnode).toBe(compat ? 'function' : 'undefined')
    })
    it('save on blur, once, not while typing', async () => {
      await show({ value: 'old' })
      await type('  new text ')
      expect(saved).toEqual([])
      await blur()
      expect(saved).toEqual(['new text'])
      expect(el().value).toBe('new text')
    })
    it('save on Enter, and not again on blur', async () => {
      await show({ value: 'old' })
      await type('new')
      await key('Enter', { isComposing: true })
      expect(saved).toEqual([])
      await key('Enter')
      await blur()
      expect(saved).toEqual(['new'])
    })
    it('Escape restores the saved text and does not close a dialog around it', async () => {
      await show({ value: 'old' })
      await type('new')
      await key('Escape')
      expect([el().value, outside]).toEqual(['old', []])
      await key('Escape')
      expect(outside).toEqual(['Escape'])
      await blur()
      expect(saved).toEqual([])
    })
    it('can be cleared; what cannot be saved stays with its reason', async () => {
      await show({ value: './public/', check: checkAddress })
      await type('')
      expect(el().value).toBe('')
      const before = el()
      await blur()
      expect([saved, el().value, host.querySelector('[role=alert]')?.textContent]).toEqual([[], '', 'Enter an address'])
      expect(el()).toBe(before)
      await type('./notes/')
      await key('Enter')
      expect([saved, host.querySelector('[role=alert]')]).toEqual([['./notes/'], null])
    })
    it('save when the page closes, unless the text is not valid', async () => {
      await show({ value: '47392', check: checkPort })
      await type('50000')
      await act(() => render(null, host))
      expect(saved).toEqual(['50000'])
      await show({ value: '47392', check: checkPort })
      await type('80')
      await act(() => render(null, host))
      expect(saved).toEqual(['50000'])
    })
    it('several lines: Enter is a new line, blur saves', async () => {
      await show({ value: 'https://a.example/', check: checkEachLine, area: true })
      await type('https://a.example/\nhttps://b.example/')
      await key('Enter')
      expect(saved).toEqual([])
      await blur()
      expect(saved).toEqual(['https://a.example/\nhttps://b.example/'])
    })
  })

  if (!compat) it('checks ports and addresses', () => {
    for (const ok of ['1025', '47392', '65535']) expect(checkPort(ok)).toBeNull()
    for (const bad of ['', '5', '80', '65536', '4e4', '-1', '50000.5']) expect(checkPort(bad), bad).not.toBeNull()
    for (const ok of ['./public/', '/profile/card#me', '@foaf:Person', 'https://a.example/', 'kitchen:start']) expect(checkAddress(ok), ok).toBeNull()
    for (const bad of ['', 'not an address', '@nosuch:x', 'ftp://a/']) expect(checkAddress(bad), bad).not.toBeNull()
    expect(checkHome('~')).not.toBeNull()
    for (const bad of ['', 'a.example', 'https://', 'https://a b/', 'javascript:alert(1)']) expect(checkWebAddress(bad), bad).not.toBeNull()
    expect([optional(checkWebAddress)(''), checkEachLine('https://a.example/\n\n x')]).toEqual([null, expect.stringContaining('“x”')])
  })
}
