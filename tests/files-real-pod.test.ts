/**
 * The engine against a real pod server. Skipped unless a TEST pod is given:
 *   DK_TEST_POD=http://127.0.0.1:<port>/me/ DK_TEST_IDP=https://localhost:<port>/ DK_TEST_ACCOUNT=<test-account.json>
 *   NODE_EXTRA_CA_CERTS=<tls/ca.pem> npx vitest run tests/files-real-pod.test.ts
 * (backend/start-test-idp.sh and start-embedded-pod.sh start both.)
 */
import { readFileSync } from 'node:fs'
import * as $rdf from 'rdflib'
import { beforeAll, describe, expect, it } from 'vitest'
import { effectiveAcl, saveAcl, removeOwnAcl } from '../src/features/files/engine/acl'
import { makePlan } from '../src/features/files/engine/plan'
import { podSpace, type Fetch } from '../src/features/files/engine/pod'
import { runPlan } from '../src/features/files/engine/run'

const POD = process.env.DK_TEST_POD ?? ''
// Never anything but a pod on this machine.
const local = /^http:\/\/127\.0\.0\.1:\d+\//.test(POD)

describe.skipIf(!local)('real pod server', () => {
  let fetch_: Fetch
  let me = ''
  const T = `${POD}public/engine-test-${Date.now()}/`
  beforeAll(async () => {
    const lib = await import(/* @vite-ignore */ new URL('../backend/test-login.mjs', import.meta.url).href)
    const { email, password } = JSON.parse(readFileSync(process.env.DK_TEST_ACCOUNT!, 'utf8'))
    const s = await lib.loginClientCredentials({ issuer: process.env.DK_TEST_IDP, email, password })
    me = s.webId
    fetch_ = (url, init = {}) => lib.dpopFetch(s, url, { ...init, headers: Object.fromEntries(new Headers(init.headers)) })
  })
  const space = () => podSpace(fetch_, $rdf)
  const op = async (action: 'copy' | 'move' | 'delete', source: string, target?: string, conflict: 'replace' | 'keep-target' = 'keep-target') =>
    runPlan(await makePlan({ action, jobs: [{ source, target }], source: space(), withAcl: true, conflict }), { targetWebId: me })

  it('copies, changes permissions, renames and deletes without leftovers', async () => {
    const sp = space()
    const bytes = new Uint8Array(300_000).map((_, i) => (i * 31) % 256)
    await sp.mkdir(`${T}src/`)
    await sp.mkdir(`${T}src/empty/`)
    await sp.write(`${T}src/s%20p%23a%3F%C3%BC%25.bin`, bytes, { type: 'application/x-odd', create: true })
    await sp.write(`${T}src/sub/deep/n.ttl`, new TextEncoder().encode('<#a> <#b> <../../x>.'), { type: 'text/turtle', create: true })
    const eff = await effectiveAcl(sp, `${T}src/sub/`)
    const own = await saveAcl(sp, eff, { rows: eff.doc.rows.filter((r) => r.who !== 'public'), other: [] }, { me, owners: [me] })
    expect(own.own).toBe(true)

    expect(await op('copy', `${T}src/`, `${T}copy/`)).toMatchObject({ ok: true, copied: 2, verified: 2, foldersCreated: 4, permissions: 1, failures: [] })
    expect((await sp.read(`${T}copy/s%20p%23a%3F%C3%BC%25.bin`)).bytes).toEqual(bytes)
    expect((await fetch(`${T}copy/sub/deep/n.ttl`)).status).toBe(401)
    expect((await fetch(`${T}copy/s%20p%23a%3F%C3%BC%25.bin`)).status).toBe(200)

    await sp.write(`${T}copy/only-here.txt`, new TextEncoder().encode('x'), { type: 'text/plain' })
    expect(await op('copy', `${T}src/`, `${T}copy/`, 'replace')).toMatchObject({ failures: [], copied: 2, deleted: 1 })

    expect(await op('move', `${T}copy/`, `${T}moved/`)).toMatchObject({ ok: true, copied: 2, failures: [] })
    expect(await sp.list(`${T}copy/`)).toBeNull()
    expect((await fetch_(`${T}copy/sub/.acl`)).status).toBe(404)
    expect((await removeOwnAcl(sp, await effectiveAcl(sp, `${T}moved/sub/`), { me, owners: [me] })).own).toBe(false)

    expect((await makePlan({ action: 'delete', jobs: [{ source: POD }], source: sp })).problems[0]).toMatch(/root of a pod/)
    expect(await op('delete', T)).toMatchObject({ ok: true, failures: [] })
    expect(await sp.stat(T)).toBeNull()
  })
})
