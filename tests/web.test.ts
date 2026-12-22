import { expect, it } from 'vitest'
import { parseWebUri, sameRect, toPoints, webUri } from '../src/features/web/model'

it('only opens http and https addresses', () => {
  expect(parseWebUri(webUri('https://a/?b=1&c#d'))).toBe('https://a/?b=1&c#d')
  for (const u of ['javascript:alert(1)', 'file:///etc/passwd', 'kitchen:settings', 'tauri://localhost/', '', 'nonsense']) expect(parseWebUri(webUri(u))).toBeNull()
  expect(parseWebUri('kitchen:web')).toBeNull()
})
it('follows the text size of the app', () => {
  const r = toPoints({ x: 10, y: 100, width: 500, height: 300 }, 1.2)
  expect(r).toEqual({ x: 12, y: 120, width: 600, height: 360 })
  expect(sameRect(r, { ...r })).toBe(true)
  expect(sameRect(null, r)).toBe(false)
})
