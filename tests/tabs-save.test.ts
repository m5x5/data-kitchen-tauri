// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
vi.mock('../src/solid', () => ({ mash: { outliner: () => ({ GotoSubject() {} }) }, routedFetch: {}, login: async () => {} }))
const docs: Record<string, any> = {}
vi.mock('../src/backend', () => ({ inTauri: false, backend: { writeDoc: async (n: string, d: any) => { docs[n] = structuredClone(d) }, readDoc: async () => null } }))
import { store } from '../src/store'
import { tabs } from '../src/tabs'

it('tabs opened just before the window is left (login, restart) are saved', async () => {
  tabs.init(document.body.appendChild(document.createElement('div')), { start: () => null, help: () => null } as any)
  await store.flush()
  expect(docs.state.tabs).toEqual([]) // nothing restored yet: the saved tabs are not touched
  tabs.open('kitchen:start')
  tabs.open('kitchen:help')
  await store.flush() // what login() does before it navigates away
  expect(docs.state.tabs.map((t: any) => t.history.entries.at(-1))).toEqual(['kitchen:start', 'kitchen:help'])
  expect(docs.state.activeTab).toBe(1)
})
