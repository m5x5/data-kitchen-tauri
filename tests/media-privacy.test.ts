// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchJson, PRIVATE_IMG, withoutReferrer } from '../src/features/media/net'
import { sanitizeArticle } from '../src/features/news/article'

afterEach(() => vi.unstubAllGlobals())

const features = join(process.cwd(), 'src/features')
const FOLDERS = ['media', 'music', 'movies', 'spoken-word', 'news', 'images', 'weather', 'clock', 'calendar', 'search', 'home']
const sources = FOLDERS.flatMap((f) => readdirSync(join(features, f)).filter((n) => /\.tsx?$/.test(n)).map((n) => ({ name: `${f}/${n}`, text: readFileSync(join(features, f, n), 'utf8') })))

describe('requests to other sites', () => {
  it('go out without cookies, login or referrer, and callers cannot change that', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"ok":1}'))
    vi.stubGlobal('fetch', fetch)
    await fetchJson('https://example.org/x', 'Example', { credentials: 'include', referrerPolicy: 'unsafe-url' })
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })
  })
  it('have the policy on elements', () => {
    expect(PRIVATE_IMG).toEqual({ referrerpolicy: 'no-referrer' })
    expect(withoutReferrer(document.createElement('audio')).getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(sanitizeArticle('<img src="/a.jpg" referrerpolicy="unsafe-url">', 'https://example.org/')).toContain('referrerpolicy="no-referrer"')
  })
  it('all use the shared helper', () => {
    for (const { name, text } of sources) {
      for (const tag of text.match(/<img\b[^\n]*/g) ?? []) expect(tag, name).toContain('{...PRIVATE_IMG}')
      for (const line of text.match(/[^\n]*createElement\('(?:audio|video|img)'\)[^\n]*/g) ?? []) expect(line, name).toContain('withoutReferrer(')
      // CSS pictures take no policy of their own.
      expect(text, name).not.toMatch(/backgroundImage|url\(\$\{|url\("\$\{/)
      if (name !== 'media/net.ts') expect(text, name).not.toMatch(/\bfetch\(|new Image\(|new Audio\(/)
    }
  })
  it('leave the rest of the window alone', () => {
    expect(readFileSync(join(process.cwd(), 'index.html'), 'utf8')).not.toMatch(/name="referrer"/)
  })
})
