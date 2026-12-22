import * as $rdf from 'rdflib'
import { beforeEach, describe, expect, it } from 'vitest'
import { makePlan, resolveJob, countText, type PlanRequest } from '../src/features/files/engine/plan'
import { agentsOf, groupsOf, parseAcl } from '../src/features/files/engine/acl'
import { parseLinks, podSpace } from '../src/features/files/engine/pod'
import { runPlan, type RunOptions } from '../src/features/files/engine/run'
import { encodeName, isInside, parentOf, sameUrl } from '../src/features/files/engine/url'
import { ACL_PREFIX, ME, MemoryPod } from './files-memory-pod'

const A = 'https://a.example/pod/'
const B = 'https://b.example/pod/'
let a: MemoryPod
let b: MemoryPod
const space = (p: MemoryPod) => podSpace(p.fetch, $rdf)
const plan = (r: Partial<PlanRequest> & Pick<PlanRequest, 'action' | 'jobs'>) => makePlan({ source: space(a), target: space(b), ...r })
const run = async (r: Partial<PlanRequest> & Pick<PlanRequest, 'action' | 'jobs'>, o: RunOptions = {}) => runPlan(await plan(r), { targetWebId: ME, ...o })
const writes = (p: MemoryPod) => p.log.filter((l) => /^(PUT|DELETE)/.test(l))

beforeEach(() => {
  a = new MemoryPod(A)
  b = new MemoryPod(B)
  a.put('docs/one.txt', 'one', 'text/plain')
  a.put('docs/sub/two.ttl', '<#a> <#b> <../one.txt>.')
  a.put('docs/sub/deep/three.txt', 'three', 'text/plain')
  a.mkdir('docs/empty/')
})

describe('addresses', () => {
  it('compares and nests addresses', () => {
    expect(sameUrl('HTTPS://A.example:443/x%7e', 'https://a.example/x~')).toBe(true)
    expect(sameUrl('http://localhost:1/a%2fb', 'http://127.0.0.1:1/a%2Fb')).toBe(true)
    expect(sameUrl('https://a.example/a%2Fb', 'https://a.example/a/b')).toBe(false)
    expect(isInside('https://a.example/x/../docs/y', 'https://a.example/docs/')).toBe(true)
    expect(isInside('https://a.example/docs2/', 'https://a.example/docs')).toBe(false)
    expect(parentOf('https://a.example/')).toBeNull()
    expect(parentOf('https://a.example/x/y/')).toBe('https://a.example/x/')
    expect(encodeName('ä #1?.txt')).toBe('%C3%A4%20%231%3F.txt')
    for (const bad of ['', '..', 'a/b', 'x.acl']) expect(() => encodeName(bad)).toThrow()
  })
  it('reads Link headers', () => {
    expect(parseLinks('<x.acl>; rel="acl", <https://t/a,b>; rel="type foo"; title="a, b"', 'https://p/d/x')).toEqual([['https://p/d/x.acl', 'acl'], ['https://t/a,b', 'type'], ['https://t/a,b', 'foo']])
  })
  it('works out what was meant', async () => {
    expect(await resolveJob(space(a), A + 'docs', B + 'x')).toEqual({ source: A + 'docs/', target: B + 'x/' })
    expect(await resolveJob(space(a), A + 'docs/one.txt#it', B + 'in/')).toEqual({ source: A + 'docs/one.txt', target: B + 'in/one.txt' })
  })
})

describe('copy', () => {
  it('copies nested folders, verifies each file and leaves the source alone', async () => {
    const p = await plan({ action: 'copy', jobs: [{ source: A + 'docs/', target: B + 'copy/' }] })
    expect([p.files, p.folders, p.conflicts.length, p.problems]).toEqual([3, 4, 0, []])
    expect(countText(p.files, p.folders)).toBe('3 files and 4 folders')
    expect(writes(a).length + writes(b).length).toBe(0)
    const before = a.tree()
    const r = await runPlan(p)
    expect(r).toMatchObject({ ok: true, copied: 3, verified: 3, foldersCreated: 4, failures: [], deleted: 0 })
    expect(b.tree()).toEqual(['.acl', 'copy/', 'copy/empty/', 'copy/one.txt', 'copy/sub/', 'copy/sub/deep/', 'copy/sub/deep/three.txt', 'copy/sub/two.ttl'])
    expect(b.files.get(B + 'copy/sub/two.ttl')!.type).toBe('text/turtle')
    expect(a.tree()).toEqual(before)
  })

  it('keeps special characters and binary content byte for byte', async () => {
    const bytes = new Uint8Array(70000).map((_, i) => (i * 7) % 256)
    const names = ['s%20p%23a%3F%C3%BC%25.bin', 'a%2Fb.bin', "it's(1)&+.bin", '%F0%9F%8D%B3.bin']
    for (const n of names) a.put('x/' + n, bytes, 'image/x-test')
    const r = await run({ action: 'copy', jobs: [{ source: A + 'x/', target: B + 'y/' }] })
    expect(r.failures).toEqual([])
    for (const n of names) {
      expect(b.files.get(B + 'y/' + n)?.bytes).toEqual(bytes)
      expect(b.files.get(B + 'y/' + n)?.type).toBe('image/x-test')
    }
  })

  it('handles conflicts the way that was chosen', async () => {
    const setup = () => {
      b = new MemoryPod(B)
      b.put('t/one.txt', 'old', 'text/plain')
      b.put('t/extra/e.txt', 'extra', 'text/plain')
      b.put('t/sub/only.txt', 'only', 'text/plain')
    }
    const jobs = [{ source: A + 'docs/', target: B + 't/' }]
    setup()
    const keep = await run({ action: 'copy', jobs, conflict: 'keep-target' })
    expect(keep).toMatchObject({ ok: true, copied: 2, skipped: 1, deleted: 0 })
    expect(b.text('t/one.txt')).toBe('old')
    setup()
    const p = await plan({ action: 'copy', jobs, conflict: 'keep-source' })
    expect(p.conflicts.map((c) => c.target)).toEqual([B + 't/one.txt'])
    expect(await runPlan(p)).toMatchObject({ ok: true, copied: 3, deleted: 0 })
    expect(b.text('t/one.txt')).toBe('one')
    expect(b.text('t/extra/e.txt')).toBe('extra')
    setup()
    const rep = await plan({ action: 'copy', jobs, conflict: 'replace' })
    expect(rep.removals.map((e) => e.url).sort()).toEqual([B + 't/extra/', B + 't/extra/e.txt', B + 't/sub/only.txt'])
    expect(await runPlan(rep)).toMatchObject({ ok: true, copied: 3, deleted: 3 })
    expect(b.tree().filter((x) => !x.endsWith('.acl')).map((x) => x.replace('t/', 'docs/'))).toEqual(a.tree().filter((x) => !x.endsWith('.acl')))
  })

  it('reports a file where a folder should go, and the reverse', async () => {
    b.put('t/sub', 'a file', 'text/plain')
    b.put('t/one.txt/x', 'a folder', 'text/plain')
    const r = await run({ action: 'copy', jobs: [{ source: A + 'docs/', target: B + 't/' }], conflict: 'keep-source' })
    expect(r.ok).toBe(false)
    expect(r.failures.map((f) => f.url).sort()).toEqual(['t/one.txt', 't/sub/', 't/sub/deep/', 't/sub/deep/three.txt', 't/sub/two.ttl'].map((x) => B + x))
    expect(b.text('t/sub')).toBe('a file')
  })

  it('does not overwrite something that appeared or changed after the plan', async () => {
    b.put('t/one.txt', 'old', 'text/plain')
    const p = await plan({ action: 'copy', jobs: [{ source: A + 'docs/', target: B + 't/' }], conflict: 'keep-source' })
    b.put('t/one.txt', 'edited meanwhile', 'text/plain')
    b.put('t/sub/two.ttl', '<#new> <#x> <#y>.')
    const r = await runPlan(p)
    expect(r.failures.map((f) => f.url).sort()).toEqual([B + 't/one.txt', B + 't/sub/two.ttl'])
    expect(b.text('t/one.txt')).toBe('edited meanwhile')
    expect(b.text('t/sub/two.ttl')).toContain('#new')
  })

  it('refuses a folder inside itself, the same place, and a target that would clear the source', async () => {
    const same = (source: string, target: string, conflict?: 'replace') => makePlan({ action: 'copy', jobs: [{ source, target }], source: space(a), conflict })
    expect((await same(A + 'docs/', A + 'docs/sub/new/')).problems[0]).toMatch(/into itself/)
    expect((await same(A + 'docs/', A + 'x/%2e%2e/docs/in/')).problems[0]).toMatch(/into itself/)
    expect((await same(A + 'docs/', A + 'docs/')).problems[0]).toMatch(/the same/)
    expect((await same(A + 'docs/sub/', A + 'docs/', 'replace')).problems[0]).toMatch(/source is inside/)
    await expect(runPlan(await same(A + 'docs/', A + 'docs/'))).rejects.toThrow()
    expect(writes(a)).toEqual([])
  })

  it('ignores members a server lists outside the folder', async () => {
    a.extraMembers['docs/'] = ['https://elsewhere.example/secret', A + 'private/', A + 'docs/../up.txt']
    a.put('private/p.txt', 'p', 'text/plain')
    const p = await plan({ action: 'copy', jobs: [{ source: A + 'docs/', target: B + 't/' }] })
    expect(p.items.every((i) => i.source.startsWith(A + 'docs/') && i.target.startsWith(B + 't/'))).toBe(true)
    expect(p.warnings.length).toBeGreaterThan(0)
  })
})

describe('permissions', () => {
  const rule = `${ACL_PREFIX}<#pub> a acl:Authorization; acl:agentClass foaf:Agent; acl:accessTo <./one.txt>; acl:mode acl:Read.
    <#own> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./one.txt>; acl:mode acl:Read, acl:Write, acl:Control.
    <#app> a acl:Authorization; acl:agent <https://friend.example/#i>; acl:origin <https://app.example>; acl:accessTo <./one.txt>; acl:mode acl:Read.`

  it('copies them with the new address, keeps rules it does not know, or leaves them out', async () => {
    a.put('docs/one.txt.acl', rule)
    const r = await run({ action: 'copy', withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'c/' }] })
    expect(r).toMatchObject({ ok: true, permissions: 1 })
    b.agent = null
    expect((await b.fetch(B + 'c/one.txt')).status).toBe(200)
    expect((await b.fetch(B + 'c/sub/two.ttl')).status).toBe(401)
    expect(b.text('c/one.txt.acl')).toMatch(/app\.example/)
    expect(b.text('c/one.txt.acl')).not.toContain('a.example')
    b.agent = ME
    await run({ action: 'copy', jobs: [{ source: A + 'docs/one.txt', target: B + 'plain.txt' }] })
    expect(b.text('plain.txt.acl')).toBeUndefined()
  })

  it('never locks out whoever controls the target', async () => {
    const other = 'https://other.example/#me'
    a.put('docs/.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Control.`)
    b = new MemoryPod(B, other, other)
    const r = await run({ action: 'copy', withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'c/' }] }, { targetWebId: other })
    expect(r.failures).toEqual([])
    expect(b.modes(B + 'c/').has('Control')).toBe(true)
    expect(b.modes(B + 'c/sub/deep/three.txt').has('Write')).toBe(true)
    b.agent = ME
    expect(b.modes(B + 'c/one.txt').has('Read')).toBe(true)
  })

  it('sets them before the content, so a private file is never public in between', async () => {
    b.put('open/.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.
      <#p> a acl:Authorization; acl:agentClass foaf:Agent; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read.`)
    a.put('docs/.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`)
    a.put('docs/one.txt.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./one.txt>; acl:mode acl:Read, acl:Write, acl:Control.`)
    a.put('solo.txt', 'solo', 'text/plain')
    a.put('solo.txt.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./solo.txt>; acl:mode acl:Read, acl:Write, acl:Control.`)
    const leaks: string[] = []
    b.intercept = () => {
      b.agent = null
      for (const u of b.files.keys()) if (u.startsWith(B + 'open/c') && !u.endsWith('.acl') && b.modes(u).has('Read')) leaks.push(u)
      b.agent = ME
    }
    const r = await run({ action: 'copy', withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'open/c/' }, { source: A + 'solo.txt', target: B + 'open/c.txt' }] })
    expect(r.failures).toEqual([])
    expect(leaks).toEqual([])
  })

  it('does not leave a file behind when its permissions cannot be set', async () => {
    a.put('docs/one.txt.acl', rule)
    b.intercept = (m, u) => (m === 'PUT' && u.endsWith('one.txt.acl') ? 500 : undefined)
    const r = await run({ action: 'move', withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'c/' }] })
    expect(r.failures).toMatchObject([{ url: B + 'c/one.txt', step: 'permissions' }])
    expect(b.text('c/one.txt')).toBeUndefined()
    expect(a.text('docs/one.txt')).toBe('one')
  })
})

describe('move', () => {
  it('deletes the source after everything is verified, permission files included', async () => {
    a.put('docs/sub/.acl', a.text('.acl')!)
    const r = await run({ action: 'move', withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'm/' }] })
    expect(r).toMatchObject({ ok: true, copied: 3, verified: 3, deleted: 7 })
    expect(a.tree()).toEqual(['.acl'])
    expect(b.text('m/sub/deep/three.txt')).toBe('three')
    const firstDelete = a.log.findIndex((l) => l.startsWith('DELETE'))
    expect(a.log.slice(firstDelete).some((l) => l === 'GET docs/one.txt')).toBe(false)
  })

  it('deletes nothing when one file fails halfway, and names it', async () => {
    b.intercept = (m, u) => (m === 'PUT' && u.endsWith('three.txt') ? 507 : undefined)
    const before = a.tree()
    const r = await run({ action: 'move', jobs: [{ source: A + 'docs/', target: B + 'm/' }] })
    expect(r).toMatchObject({ ok: false, copied: 2, deleted: 0 })
    expect(r.failures).toMatchObject([{ url: B + 'm/sub/deep/three.txt', step: 'write', message: expect.stringContaining('507') }])
    expect(a.tree()).toEqual(before)
    expect(writes(a)).toEqual([])
  })

  it('deletes nothing when a copy comes back different', async () => {
    b.intercept = (m, u) => { if (m === 'GET' && u.endsWith('one.txt')) b.files.get(u)!.bytes = new Uint8Array([1]) }
    const r = await run({ action: 'move', jobs: [{ source: A + 'docs/', target: B + 'm/' }] })
    expect(r.failures).toMatchObject([{ step: 'verify' }])
    expect(writes(a)).toEqual([])
  })

  it('accepts RDF that the server wrote differently, but not with other statements', async () => {
    b.intercept = (m, u) => { if (m === 'GET' && u.endsWith('two.ttl')) b.files.get(u)!.bytes = new TextEncoder().encode(`<${B}m/sub/two.ttl#a> <${B}m/sub/two.ttl#b> <${B}m/one.txt> .`) }
    expect((await run({ action: 'move', jobs: [{ source: A + 'docs/', target: B + 'm/' }] })).ok).toBe(true)
  })

  it('leaves files that were not copied at the source', async () => {
    b.put('m/one.txt', 'other', 'text/plain')
    const r = await run({ action: 'move', conflict: 'keep-target', jobs: [{ source: A + 'docs/', target: B + 'm/' }] })
    expect(r.kept.map((k) => k.url)).toEqual([A + 'docs/one.txt'])
    expect(a.tree()).toEqual(['.acl', 'docs/', 'docs/one.txt'])
  })

  it('does not delete a source file that changed after it was copied', async () => {
    b.intercept = (m, u) => { if (m === 'GET' && u.endsWith('three.txt')) a.put('docs/one.txt', 'new text', 'text/plain') }
    const r = await run({ action: 'move', jobs: [{ source: A + 'docs/', target: B + 'm/' }] }, { parallel: 1 })
    expect(a.text('docs/one.txt')).toBe('new text')
    expect(r.failures.some((f) => f.url === A + 'docs/one.txt' && f.step === 'delete')).toBe(true)
  })

  it('renames inside one pod and notes links to the old address', async () => {
    a.put('docs/abs.ttl', `<${A}docs/one.txt> <#b> <#c>.`)
    const r = await makePlan({ action: 'move', jobs: [{ source: A + 'docs/', target: A + 'papers/' }], source: space(a) }).then((p) => runPlan(p))
    expect(r.ok).toBe(true)
    expect(a.tree()).toContain('papers/sub/two.ttl')
    expect(a.tree().some((x) => x.startsWith('docs'))).toBe(false)
    expect(r.notes.join()).toContain('papers/abs.ttl contains links to the old address')
  })
})

describe('groups in permissions', () => {
  const FRIEND = 'https://friend.example/#i'
  const STRANGER = 'https://stranger.example/#i'
  const team = (who: string) => `@prefix vcard: <http://www.w3.org/2006/vcard/ns#>. <#team> a vcard:Group; vcard:hasMember <${who}>.`
  const card = (name: string) => `<#me> <http://xmlns.com/foaf/0.1/name> "${name}".`
  const OLD = A + 'docs/team.ttl#team'
  const NEW = B + 'm/team.ttl#team'
  const go = (action: 'move' | 'copy', o: Partial<PlanRequest> = {}) => run({ action, withAcl: true, jobs: [{ source: A + 'docs/', target: B + 'm/' }], ...o }, { parallel: 1 })
  const groups = (path: string) => { const doc = b.text(path + '.acl'); return doc === undefined ? undefined : groupsOf(parseAcl($rdf, doc, B + path + '.acl', B + path)) }
  /** Whenever something is requested: no rule names a target file that lists somebody else or does not exist yet. */
  const watch = (list: string, cardText?: string) => {
    b.intercept = () => {
      if (!['m/', 'm/one.txt'].some((x) => groups(x)?.includes(NEW))) return
      expect(b.text('m/team.ttl')).toBe(list)
      if (cardText) expect(b.text('m/card')).toBe(cardText)
    }
  }

  beforeEach(() => {
    a.put('docs/team.ttl', team(FRIEND))
    a.put('docs/one.txt.acl', `${ACL_PREFIX}<#g> a acl:Authorization; acl:agentGroup <team.ttl#team>; acl:accessTo <one.txt>; acl:mode acl:Read.
      <#app> a acl:Authorization; acl:agentGroup <team.ttl#team>; acl:origin <https://app.example>; acl:accessTo <one.txt>; acl:mode acl:Write.
      <#p> a acl:Authorization; acl:agent <people/x#me>, <#local>; acl:accessTo <one.txt>; acl:mode acl:Read.
      <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <one.txt>; acl:mode acl:Read, acl:Write, acl:Control.`)
    watch(team(FRIEND))
  })

  it('move: the new address is named once the file is verified; people and apps keep theirs', async () => {
    a.put('docs/.acl', `${ACL_PREFIX}<#g> a acl:Authorization; acl:agentGroup <./team.ttl#team>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read.
      <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`)
    const r = await go('move')
    expect(r).toMatchObject({ ok: true, notes: [] })
    expect([groups('m/'), groups('m/one.txt')]).toEqual([[NEW], [NEW]])
    const t = parseAcl($rdf, b.text('m/one.txt.acl')!, B + 'm/one.txt.acl', B + 'm/one.txt')
    expect(t.rows.filter((x) => x.who === 'agent').map((x) => x.id)).toEqual(expect.arrayContaining([A + 'docs/people/x#me', A + 'docs/one.txt.acl#local']))
    expect(t.other.some((s) => s.object.value === 'https://app.example')).toBe(true)
    expect(a.tree()).toEqual(['.acl'])
  })

  it('move, another group file kept in the target: rules and file are not copied, the report names it', async () => {
    b.put('m/team.ttl', team(STRANGER))
    const before = a.tree()
    const r = await go('move', { conflict: 'keep-target' })
    expect(r).toMatchObject({ ok: false, deleted: 0, failures: [{ url: B + 'm/one.txt', step: 'permissions', message: expect.stringContaining('team.ttl') }] })
    expect([b.text('m/one.txt'), b.text('m/one.txt.acl'), b.text('m/team.ttl')]).toEqual([undefined, undefined, team(STRANGER)])
    expect(a.tree()).toEqual(before)
  })

  it('move, a new folder with such rules is not created either', async () => {
    a.put('docs/sub/.acl', `${ACL_PREFIX}<#g> a acl:Authorization; acl:agentGroup <../team.ttl#team>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read.
      <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`)
    b.put('m/team.ttl', team(STRANGER))
    const r = await go('move', { conflict: 'keep-target' })
    expect(r.failures.map((f) => f.url)).toContain(B + 'm/sub/')
    expect(b.tree().some((x) => x.startsWith('m/sub'))).toBe(false)
  })

  it('move, the same group file is there already: the new address is right', async () => {
    b.put('m/team.ttl', team(FRIEND))
    expect((await go('move', { conflict: 'keep-target' })).ok).toBe(true)
    expect(groups('m/one.txt')).toEqual([NEW])
  })

  it.each(['keep-source', 'replace'] as const)('move, %s: named only after the other file was replaced', async (conflict) => {
    b.put('m/team.ttl', team(STRANGER))
    expect((await go('move', { conflict })).ok).toBe(true)
    expect([b.text('m/team.ttl'), groups('m/one.txt')]).toEqual([team(FRIEND), [NEW]])
  })

  it.each(['new', 'existing'])('move, a failed write of the group file (%s): old address, nothing deleted', async (state) => {
    if (state === 'existing') b.put('m/team.ttl', team(STRANGER))
    b.intercept = (m, u) => (m === 'PUT' && u.endsWith('team.ttl') ? 507 : undefined)
    const before = a.tree()
    expect(await go('move', { conflict: 'keep-source' })).toMatchObject({ ok: false, deleted: 0 })
    expect(groups('m/one.txt')).toEqual([OLD])
    expect(a.tree()).toEqual(before)
  })

  it('move, the new address cannot be written: nothing deleted, the old one stays', async () => {
    let n = 0
    b.intercept = (m, u) => (m === 'PUT' && u.endsWith('one.txt.acl') && ++n === 2 ? 507 : undefined)
    expect(await go('move')).toMatchObject({ ok: false, deleted: 0, failures: [{ step: 'permissions' }] })
    expect(groups('m/one.txt')).toEqual([OLD])
  })

  it('move, a group file that is not part of it keeps its address', async () => {
    const jobs = [{ source: A + 'docs/one.txt', target: B + 'm/one.txt' }]
    b.put('m/team.ttl', team(STRANGER))
    expect((await go('move', { jobs })).ok).toBe(true)
    expect(groups('m/one.txt')).toEqual([OLD])
    expect(a.text('docs/team.ttl')).toBe(team(FRIEND))
  })

  it('move, single files selected together: the group follows to its new name', async () => {
    const jobs = [{ source: A + 'docs/one.txt', target: B + 'x/one.txt' }, { source: A + 'docs/team.ttl', target: B + 'x/people.ttl' }]
    expect((await go('move', { jobs })).ok).toBe(true)
    expect(groups('x/one.txt')).toEqual([B + 'x/people.ttl#team'])
  })

  describe('with members named in a neighbouring card', () => {
    beforeEach(() => { a.put('docs/team.ttl', team('card#me')); a.put('docs/card', card('Ann')); watch(team('card#me'), card('Ann')) })

    it('move: follows when the card moved as well', async () => {
      expect((await go('move')).ok).toBe(true)
      expect([groups('m/one.txt'), b.text('m/card')]).toEqual([[NEW], card('Ann')])
      expect(a.tree()).toEqual(['.acl'])
    })
    it('move, another card kept in the target: refused, the report names it', async () => {
      b.put('m/card', card('Mallory'))
      const r = await go('move', { conflict: 'keep-target' })
      expect(r).toMatchObject({ ok: false, deleted: 0, failures: [{ url: B + 'm/one.txt', message: expect.stringContaining('card') }] })
      expect([b.text('m/one.txt'), b.text('m/one.txt.acl')]).toEqual([undefined, undefined])
    })
    it('move, the card is not part of it: the group stays at its old address and is not deleted', async () => {
      a.put('docs/team.ttl', team('../card#me'))
      a.put('card', card('Ann'))
      b.put('card', card('Mallory'))
      const r = await go('move')
      expect(r.ok).toBe(true)
      expect(groups('m/one.txt')).toEqual([OLD])
      expect(a.text('docs/team.ttl')).toBe(team('../card#me'))
      expect(r.kept.map((k) => k.url)).toEqual([A + 'docs/team.ttl'])
      expect(r.notes.join()).toContain('would mean other people')
    })
    it.each(['keep-target', 'keep-source', 'replace'] as const)('copy, another card in the target (%s): old address', async (conflict) => {
      b.put('m/card', card('Mallory'))
      expect((await go('copy', { conflict })).ok).toBe(true)
      expect(groups('m/one.txt')).toEqual([OLD])
    })
  })

  it.each(['keep-target', 'keep-source', 'replace'] as const)('copy, another group file in the target (%s): old address', async (conflict) => {
    b.put('m/team.ttl', team(STRANGER))
    expect((await go('copy', { conflict })).ok).toBe(true)
    expect([groups('m/one.txt'), b.text('m/one.txt')]).toEqual([[OLD], 'one'])
  })

  it('move, a card that rules or a group name: the report says who loses access', async () => {
    const ann = A + 'docs/ann#me'
    a.put('docs/ann', card('Ann'))
    a.put('docs/team.ttl', team(ann))
    a.put('docs/sub/two.ttl.acl', `${ACL_PREFIX}<#a> a acl:Authorization; acl:agent <${ann}>; acl:accessTo <two.ttl>; acl:mode acl:Read.
      <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <two.ttl>; acl:mode acl:Read, acl:Write, acl:Control.`)
    const r = await go('move')
    expect(r.ok).toBe(true)
    expect(agentsOf(parseAcl($rdf, b.text('m/sub/two.ttl.acl')!, B + 'm/sub/two.ttl.acl', B + 'm/sub/two.ttl'))).toContain(ann)
    const lost = r.notes.filter((n) => n.includes('was moved to'))
    expect(lost).toEqual([expect.stringContaining(`${ann} was moved to ${B}m/ann`)])
    expect(lost[0]).toMatch(/and 1 more still name the old address.*loses access/)
    // A copy leaves the card where it is, so nothing is lost.
    a.put('more/x.txt', 'x', 'text/plain')
    a.put('more/ann', card('Ann'))
    a.put('more/x.txt.acl', `${ACL_PREFIX}<#a> a acl:Authorization; acl:agent <ann#me>; acl:accessTo <x.txt>; acl:mode acl:Read. <#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <x.txt>; acl:mode acl:Read, acl:Write, acl:Control.`)
    expect((await go('copy', { jobs: [{ source: A + 'more/', target: B + 'n/' }] })).notes).toEqual([])
  })

  it('copy, a group file that is not part of it: old address', async () => {
    b.put('m/team.ttl', team(STRANGER))
    expect((await go('copy', { jobs: [{ source: A + 'docs/one.txt', target: B + 'm/one.txt' }] })).ok).toBe(true)
    expect(groups('m/one.txt')).toEqual([OLD])
  })
})

describe('delete', () => {
  const del = (...sources: string[]) => makePlan({ action: 'delete', jobs: sources.map((source) => ({ source })), source: space(a), protectedRoots: [A + 'inner/'] })

  it('names what goes, then removes files, folders and permission files', async () => {
    a.put('docs/one.txt.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <${ME}>; acl:accessTo <./one.txt>; acl:mode acl:Read, acl:Write, acl:Control.`)
    const p = await del(A + 'docs/')
    expect([p.files, p.folders]).toEqual([3, 4])
    expect(await runPlan(p)).toMatchObject({ ok: true, deleted: 7 })
    expect(a.tree()).toEqual(['.acl'])
  })

  it('never deletes, moves or clears the root of a pod, nor a folder around one', async () => {
    a.mkdir('inner/')
    expect((await del(A)).problems[0]).toMatch(/contains the pod/)
    // Known only from what the server says about it.
    expect((await makePlan({ action: 'delete', jobs: [{ source: A }], source: space(a) })).problems[0]).toMatch(/root of a pod/)
    expect((await del('https://a.example/')).problems[0]).toMatch(/root of a server/)
    expect((await del(A + 'inner/')).problems[0]).toMatch(/root of a pod/)
    expect((await makePlan({ action: 'delete', jobs: [{ source: A + 'around/' }], source: space(a), protectedRoots: [A + 'around/pod/'] })).problems[0]).toMatch(/contains the pod/)
    expect((await makePlan({ action: 'move', jobs: [{ source: A, target: B + 'x/' }], source: space(a), target: space(b) })).problems[0]).toMatch(/root of a pod/)
    expect((await makePlan({ action: 'copy', conflict: 'replace', jobs: [{ source: A + 'docs/', target: B }], source: space(a), target: space(b) })).problems[0]).toMatch(/root of a pod/)
    expect(writes(a)).toEqual([])
  })

  it('leaves a folder that got a new file meanwhile', async () => {
    const p = await del(A + 'docs/')
    a.put('docs/sub/new.txt', 'new', 'text/plain')
    const r = await runPlan(p)
    expect(a.text('docs/sub/new.txt')).toBe('new')
    expect(r.failures.map((f) => f.url)).toEqual([A + 'docs/sub/', A + 'docs/'])
  })

  it('lists unreadable parts instead of hiding them', async () => {
    a.put('docs/sub/.acl', `${ACL_PREFIX}<#o> a acl:Authorization; acl:agent <https://x.example/#x>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.`)
    const r = await runPlan(await del(A + 'docs/'))
    expect(r.failures.map((f) => f.step)).toContain('list')
    expect(a.text('docs/sub/two.ttl')).toBeDefined()
  })
})

describe('cancel', () => {
  it('stops a move before anything is deleted and says so', async () => {
    const c = new AbortController()
    b.intercept = (m, u) => { if (m === 'PUT' && u.endsWith('one.txt')) c.abort() }
    const r = await run({ action: 'move', jobs: [{ source: A + 'docs/', target: B + 'm/' }] }, { signal: c.signal, parallel: 1 })
    expect(r).toMatchObject({ cancelled: true, ok: false, deleted: 0 })
    expect(r.copied).toBeLessThan(3)
    expect(r.kept.length).toBe(3)
    expect(writes(a)).toEqual([])
  })
  it('stops planning', async () => {
    const c = new AbortController()
    c.abort()
    await expect(plan({ action: 'copy', jobs: [{ source: A + 'docs/', target: B + 'm/' }], signal: c.signal })).rejects.toThrow('Cancelled')
  })
})
