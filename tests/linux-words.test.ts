/** The Linux build of the interface (scripts/linux/words.ts). */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linuxWords, SENTENCES } from '../scripts/linux/words'

const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('e2e/'))
const source = new Map(files.map((f) => [f, readFileSync(join('src', f), 'utf8')]))
const all = [...source.values()].join('\n')

describe('words of the Linux build', () => {
  it('knows the key signs and names', () => {
    expect(linuxWords('New tab (⌘T), ⇧⌘T, ⌥⌘1–9, ⌘-click a link, ⌘↩ runs')).toBe('New tab (Ctrl+T), Ctrl+Shift+T, Ctrl+Alt+1–9, Ctrl-click a link, Ctrl+Enter runs')
    expect(linuxWords('Save to this Mac. This Mac’s clock. Show in Finder. in a Mac app')).toBe('Save to this computer. This computer’s clock. Show in the file manager. in an app')
    expect(linuxWords('if (e.metaKey) go()')).toBe('if (e.ctrlKey) go()')
  })
  it('still finds the sentences it replaces', () => {
    for (const [mac] of SENTENCES) expect(all, mac).toContain(mac)
  })
  it('leaves no Mac words in what people read', () => {
    const left: string[] = []
    for (const [f, text] of source) {
      const code = linuxWords(text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
      code.split('\n').forEach((l) => { if (/macOS|\bMac\b|Finder\b|Keychain|[⌘⌥⇧]/.test(l) && !/openFinder|fromFinder/.test(l)) left.push(`${f}: ${l.trim().slice(0, 160)}`) })
    }
    expect(left).toEqual([])
  })
})
