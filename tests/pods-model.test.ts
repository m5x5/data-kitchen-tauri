import { describe, expect, it } from 'vitest'
import { crumbs, dropProblem, loadSaved, NONE, select, visible } from '../src/features/pods/model'

const P = 'https://p.example/me/'
const e = (n: string) => ({ url: P + n, container: n.endsWith('/') })
const list = ['a', 'b', 'c', 'd'].map(e)

describe('pod browser', () => {
  it('shows folders first, sorted by number and name, and filters', () => {
    const l = ['b10.txt', 'B2.txt', '.hidden', 'z/', '%C3%A4%20x.txt'].map(e)
    expect(visible(l, '', false).map((x) => x.url.slice(P.length))).toEqual(['z/', '%C3%A4%20x.txt', 'B2.txt', 'b10.txt'])
    expect(visible(l, 'Ä X', true)).toHaveLength(1)
  })
  it('selects one, several and ranges', () => {
    const one = select(list, NONE, P + 'b', {})
    expect(select(list, one, P + 'd', { shift: true }).urls).toEqual([P + 'b', P + 'c', P + 'd'])
    const two = select(list, one, P + 'd', { meta: true })
    expect(two.urls).toEqual([P + 'b', P + 'd'])
    expect(select(list, two, P + 'b', { meta: true }).urls).toEqual([P + 'd'])
  })
  it('builds the folder path up to the pod', () => {
    expect(crumbs(P, P + 'x%20y/z/').map((c) => c.label)).toEqual(['me', 'x y', 'z'])
  })
  it('refuses useless drops', () => {
    expect(dropProblem([P + 'x/'], P + 'x/y/')).toMatch(/itself/)
    expect(dropProblem([P + 'x/'], P + 'x/')).toMatch(/itself/)
    expect(dropProblem([P + 'a'], P)).toMatch(/Already/)
    expect(dropProblem([P + 'a', P + 'x/b'], P)).toBeNull()
  })
  it('ignores damaged memory', () => {
    const get = (v: string) => loadSaved({ getItem: () => v })
    expect(get('{oops')).toEqual({ panes: {}, added: [], hidden: false })
    expect(get(JSON.stringify({ panes: { left: { pod: P, path: 'https://evil.example/', session: 1 }, right: { pod: P, path: P + 'x/' } }, added: ['javascript:1', P, P], hidden: true })))
      .toEqual({ panes: { left: undefined, right: { pod: P, path: P + 'x/', session: 'auto' } }, added: [P], hidden: true })
  })
})
