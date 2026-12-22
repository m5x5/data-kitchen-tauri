// @vitest-environment jsdom
// Regression: a window covered at launch runs effects late. A store change that happens after the
// first render but before useStore's effect subscribes must still show up (it did not before).
import { describe, expect, it } from 'vitest'
import { h, render } from 'preact'
import { store, useStore } from '../src/store'

function Probe() {
  const s = useStore()
  return h('span', null, s.auth.webId ?? 'none')
}

// Preact runs effects after paint (rAF, or a 100 ms timeout without one) and re-renders on a microtask.
const settle = () => new Promise((r) => setTimeout(r, 200))

describe('useStore', () => {
  it('picks up changes made before its effect subscribed', async () => {
    const el = document.createElement('div')
    render(h(Probe, null), el)
    expect(el.textContent).toBe('none')
    // Change between first render and effect flush (effects have not run yet).
    store.setAuth({ webId: 'https://alice.example/profile/card#me' })
    await settle()
    expect(el.textContent).toBe('https://alice.example/profile/card#me')
    store.setAuth({ webId: null })
    await settle()
    expect(el.textContent).toBe('none')
  })
})
