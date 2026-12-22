/** The app's logins, with the real rule for which account may answer which pod. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { Account, PodLocation } from '../src/features/accounts/routing'
import { A, ANN, B, BOB, live, side, text, type Side } from './transfer-pods'

const w = vi.hoisted(() => ({ accounts: [] as Account[], locations: [] as PodLocation[], sent: [] as string[], fetch: null as never as (webId: string, u: string, i?: RequestInit) => Promise<Response> }))
vi.mock('../src/store', () => ({ store: { get config() { return { podLocations: w.locations } }, pod: null, toast() {} } }))
vi.mock('../src/features/accounts/accounts', () => ({ accounts: {
  get: (id: string) => w.accounts.find((a) => a.webId === id),
  fetchFor: (id: string) => (u: string, i?: RequestInit) => { w.sent.push(id); return w.fetch(id, u, i) },
  subscribe() {},
} }))
vi.mock('../src/features/files/format', () => ({ forget() {}, label: (u: string) => u }))
vi.mock('../src/features/files/sessions', async () => {
  const { resolveAccount } = await import('../src/features/accounts/routing')
  return { knownPods: () => [], shortId: (s: string) => s, webIdFor: (_: string, u: string) => resolveAccount(u, w.accounts, w.locations, null)?.webId ?? null }
})
const { loginAt } = await import('../src/features/transfer/app')
const { previewCopy, removeOriginals, runCopy } = await import('../src/features/transfer/copy')
const { previewSync, runSync, DbState } = await import('../src/features/transfer/sync')
const { Checks } = await import('../src/features/transfer/checks')
const { Pairs } = await import('../src/features/transfer/pairs')
const { MemoryDb } = await import('../src/features/transfer/db')

const EVE = 'https://eve.example/profile/card#me'
const account = (webId: string, ...pods: string[]): Account => ({ webId, issuer: '', pods, status: 'ready', rememberedId: null, session: false })
let a: Side, b: Side, atRequest: ((m: string, u: string) => void) | null
/** The target pod now belongs to another login, which may do everything there. */
const change = () => { w.accounts = [account(ANN, A), { ...account(BOB, B), status: 'signed-out' }, account(EVE, B)] }

beforeEach(async () => {
  a = await side(A, ANN); b = await side(B, BOB)
  await a.put('n/x.txt', text('x')); await a.put('n/y.txt', text('y'))
  await b.put('in/z.txt', text('z'))
  w.accounts = [account(ANN, A), account(BOB, B)]
  w.locations = []; w.sent = []; atRequest = null
  w.fetch = async (_, u, i) => { atRequest?.(i?.method ?? 'GET', u); const { signal, cache, redirect, ...rest } = i ?? {}; return (u.startsWith(A) ? a : b).pod.fetch(u, rest) }
})
const job = () => ({ source: `${A}n/`, from: loginAt(`${A}n/`)!, into: `${B}in/`, to: loginAt(`${B}in/`)!, conflicts: 'skip' as const })
const folders = () => ({ a: { url: `${A}n/`, login: loginAt(`${A}n/`)! }, b: { url: `${B}n/`, login: loginAt(`${B}n/`)! } })
const o = () => ({ signal: live(), checks: new Checks(new MemoryDb(), async (_, __, work) => { await work(); return true }) })

it('a check that was running stops', async () => {
  atRequest = (_, u) => { if (u.endsWith('n/x.txt')) change() }
  const r = await previewCopy(job(), o()).then((p) => p.problems.map((x) => x.reason).join(), String)
  expect(r).toMatch(/Log in again/)
  expect(w.sent).not.toContain(EVE)
})
it('a copy: nothing more is written, and it is not complete', async () => {
  const p = await previewCopy(job(), o())
  let writes = 0
  atRequest = (m, u) => { if (m === 'PUT' && u.endsWith('.txt') && !u.includes('check')) { writes++; change() } }
  const r = await runCopy(p, o()).then((x) => x.complete, () => false)
  expect(r).toBe(false)
  expect(writes).toBeLessThanOrEqual(2) // those already under way
  expect(w.sent).not.toContain(EVE)
})
it('between check and copy, and between copy and removal: refused', async () => {
  const p = await previewCopy(job(), o())
  change()
  const s = w.sent.length
  await expect(runCopy(p, o())).rejects.toThrow(/Log in again/)
  await expect(removeOriginals(p.job, { signal: live(), pairs: new Pairs({ db: new MemoryDb(), lock: async (_, __, work) => { await work(); return true }, now: Date.now, loginFor: () => ({ wait: 'none' }) }) })).rejects.toThrow(/Log in again/)
  expect(w.sent.slice(s)).toEqual([])
  expect([await a.status('n/x.txt'), await b.status('in/n/x.txt')]).toEqual([200, 404])
})
it('a pod assigned to another account counts as a change, too', async () => {
  const p = await previewCopy(job(), o())
  w.locations = [{ uri: B, name: 'b', account: EVE }]
  await expect(runCopy(p, o())).rejects.toThrow(/Log in again/)
})
it('a sync: stops, deletes nothing, and never uses the new login', async () => {
  const state = new DbState(new MemoryDb(), 'p')
  const seen = await previewSync(folders(), state, o())
  await runSync(folders(), state, {}, seen.agreement, o())
  await a.put('n/x.txt', text('newer'))
  await b.del('n/y.txt')
  const f = folders()
  atRequest = (m, u) => { if (m === 'GET' && u === `${B}n/`) change() }
  const r = await runSync(f, state, {}, null, o()).then((x) => x.failed, () => 1)
  expect(r).toBeGreaterThan(0)
  expect([await b.text('n/x.txt'), await a.status('n/y.txt')]).toEqual(['x', 200])
  expect(w.sent).not.toContain(EVE)
})
