import { beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetFeatures, feature, featurePages, features, registerFeature, runFeatureMenu, switchedOff, toolsMenuItems } from '../src/features/registry'
import { expandUri, internalPage, shortTitle } from '../src/core/uri'

const Page = () => null

describe('feature registry', () => {
  beforeEach(() => _resetFeatures())

  it('registers pages as kitchen: addresses with their title', () => {
    expect(internalPage('kitchen:ujg-demo')).toBeNull()
    registerFeature({ id: 'ujg-demo', title: 'Journey', page: Page })
    expect(internalPage('kitchen:ujg-demo')).toBe('ujg-demo')
    expect(expandUri('kitchen:ujg-demo')).toEqual({ ok: true, uri: 'kitchen:ujg-demo' })
    expect(shortTitle('kitchen:ujg-demo')).toBe('Journey')
    expect(Object.keys(featurePages())).toEqual(['ujg-demo'])
  })

  it('keeps the built-in pages valid without registration', () => {
    for (const p of ['start', 'settings', 'help', 'about', 'bookmarks']) expect(internalPage(`kitchen:${p}`)).toBe(p)
    expect(expandUri('kitchen:nope').ok).toBe(false)
  })

  it('reads the build flag that leaves features out', () => {
    expect([...switchedOff('archive, news ,')]).toEqual(['archive', 'news'])
    expect(switchedOff(undefined).size).toBe(0)
    expect(switchedOff('').size).toBe(0)
  })
  it('rejects bad and duplicate ids', () => {
    expect(() => registerFeature({ id: 'Bad Id', title: 'x' })).toThrow()
    expect(() => registerFeature({ id: 'ext:https', title: 'x' })).toThrow()
    registerFeature({ id: 'a', title: 'A' })
    expect(() => registerFeature({ id: 'a', title: 'A again' })).toThrow(/twice/)
  })

  it('orders features and builds the Tools menu without built-ins', () => {
    registerFeature({ id: 'settings', title: 'Settings', page: Page, builtin: true })
    registerFeature({ id: 'zeta', title: 'Zeta', page: Page })
    registerFeature({ id: 'alpha', title: 'Alpha', page: Page, order: 50, menu: { label: 'Alpha…', accelerator: 'CmdOrCtrl+Shift+J' } })
    registerFeature({ id: 'quiet', title: 'Quiet' })
    expect(features().map((f) => f.id)).toEqual(['alpha', 'quiet', 'settings', 'zeta'])
    expect(toolsMenuItems()).toEqual([
      { id: 'alpha', label: 'Alpha…', accelerator: 'CmdOrCtrl+Shift+J' },
      { id: 'zeta', label: 'Zeta', accelerator: undefined },
    ])
  })

  it('routes Tools menu clicks to the page or the feature action', () => {
    const run = vi.fn()
    registerFeature({ id: 'p', title: 'P', page: Page })
    registerFeature({ id: 'r', title: 'R', menu: { run } })
    const open = vi.fn()
    expect(runFeatureMenu('reload', open)).toBe(false)
    expect(runFeatureMenu('feature:p', open)).toBe(true)
    expect(open).toHaveBeenCalledWith('kitchen:p')
    runFeatureMenu('feature:r', open)
    expect(run).toHaveBeenCalledOnce()
    expect(feature('p')?.title).toBe('P')
  })
})
