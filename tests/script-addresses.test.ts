// @vitest-environment jsdom
import { beforeAll, expect, it } from 'vitest'
import { isScriptAddress, refuseScriptAddresses } from '../src/core/scriptAddresses'

beforeAll(() => refuseScriptAddresses())

it('knows script addresses in the spellings browsers accept', () => {
  for (const u of ['javascript:x', 'JavaScript:x', '  javascript:x', 'java\nscript:x', '\u0001javascript:x']) expect(isScriptAddress(u), u).toBe(true)
  for (const u of ['https://example.org/?javascript:', 'about:blank', '/x', './javascript', '', null]) expect(isScriptAddress(u)).toBe(false)
})
it('keeps them out of frames, however they are set', () => {
  const f = document.createElement('iframe')
  f.setAttribute('src', 'javascript:x')
  expect(f.getAttribute('src')).toBe('about:blank')
  f.src = 'java\tscript:x'
  expect(f.getAttribute('src')).toBe('about:blank')
  f.setAttribute('src', 'https://example.org/')
  expect(f.src).toBe('https://example.org/')
  f.setAttribute('title', 'javascript:x')
  expect(f.title).toBe('javascript:x')
  const o = document.createElement('object')
  o.setAttribute('DATA', 'javascript:x')
  expect(o.getAttribute('data')).toBe('about:blank')
})
it('does not follow them in links, and leaves other links alone', () => {
  const a = document.createElement('a')
  document.body.append(a)
  const click = (href: string) => { a.setAttribute('href', href); const e = new MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(e); return e.defaultPrevented }
  expect(click('javascript:x')).toBe(true)
  expect(click('#here')).toBe(false)
})
