import { describe, expect, it } from 'vitest'
import { bundleName, isPaneModule, loadPanes, paneConfigWatcher, orderForSubject, pinLast, type PaneModule } from '../src/core/panes'
// A pane list like the one in a pod's databrowser.html (the shipped default list is empty).
const PANE_URLS = ['person-card-pane-v2.js', 'my-activity-pane.js?v=5', 'slides-pane.js?v=8', 'history-pane.js', 'folder2-pane.js?v=3']
  .map((u) => 'https://pod.example/panes/bundles/' + u)

const pane = (name: string): PaneModule => ({ name, label: () => name, render: () => null })

describe('runtime panes', () => {
  it('validates pane modules', () => {
    expect(isPaneModule(pane('a'))).toBe(true)
    expect(isPaneModule({ name: 'x' })).toBe(false)
    expect(isPaneModule(null)).toBe(false)
  })
  it('pins folder views last', () => {
    const l = [pane('folder'), pane('a'), pane('folder2'), pane('b')]
    pinLast(l)
    expect(l.map((p) => p.name)).toEqual(['a', 'b', 'folder2', 'folder'])
  })
  it('bundleName strips query and path', () => {
    expect(bundleName('https://x/panes/bundles/slides-pane.js?v=8')).toBe('slides-pane.js')
  })
  it('orders hinted bundles first for a profile card', () => {
    const { first, rest } = orderForSubject(PANE_URLS, 'https://pod.example/alice/profile/card#me')
    expect(first.map(bundleName)).toEqual(expect.arrayContaining(['person-card-pane-v2.js', 'my-activity-pane.js', 'history-pane.js']))
    expect(first.length + rest.length).toBe(PANE_URLS.length)
    expect(orderForSubject(PANE_URLS, null).first).toEqual([])
  })
  it('loads in parallel, registers in list order, reports failures and duplicates', async () => {
    const registry = { list: [pane('folder'), pane('dup')] as PaneModule[], register(p: PaneModule) { this.list.push(p) } }
    const delays: Record<string, number> = { 'a.js': 30, 'b.js': 1 }
    const importer = async (u: string) => {
      await new Promise((r) => setTimeout(r, delays[u] ?? 0))
      if (u === 'bad.js') throw new Error('404')
      if (u === 'notpane.js') return { default: { hello: 1 } }
      if (u === 'dup.js') return { default: pane('dup') }
      return { default: pane(u.replace('.js', '')) }
    }
    const r = await loadPanes(['a.js', 'bad.js', 'b.js', 'notpane.js', 'dup.js'], registry, importer)
    expect(r.added.map((p) => p.name)).toEqual(['a', 'b'])
    expect(r.failed.map((f) => f.url)).toEqual(['bad.js', 'notpane.js'])
    expect(r.skipped).toEqual(['dup.js'])
    expect(registry.list.map((p) => p.name)).toEqual(['dup', 'a', 'b', 'folder'])
  })
  it('loads when switched on and again when an address is added while on', () => {
    let loads = 0
    const watch = paneConfigWatcher(() => { loads++ })
    watch({ enabled: false, urls: ['a.js'] })
    expect(loads).toBe(0)
    watch({ enabled: true, urls: ['a.js'] })
    expect(loads).toBe(1)
    watch({ enabled: true, urls: ['a.js'] })
    expect(loads).toBe(1)
    watch({ enabled: true, urls: ['a.js', 'b.js'] })
    expect(loads).toBe(2)
    watch({ enabled: false, urls: ['a.js', 'b.js'] })
    watch({ enabled: true, urls: ['a.js', 'b.js'] })
    expect(loads).toBe(3)
  })
})
