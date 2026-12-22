import * as $rdf from 'rdflib'
import { beforeEach, describe, expect, it } from 'vitest'
import { effectiveAcl, lockoutProblems, parseAcl, removeOwnAcl, saveAcl, serializeAcl, type AclRow } from '../src/features/files/engine/acl'
import { podSpace } from '../src/features/files/engine/pod'
import { fileManagerUri, readPrefill } from '../src/features/files/open'
import { ACL_PREFIX, ME, MemoryPod } from './files-memory-pod'

const A = 'https://a.example/pod/'
const FRIEND = 'https://friend.example/#i'
let pod: MemoryPod
const space = () => podSpace(pod.fetch, $rdf)
const row = (who: AclRow['who'], id: string, modes: AclRow['modes'], contents = true, self = true): AclRow => ({ who, id, modes, self, contents })
const owner = { me: ME, owners: [ME] }

beforeEach(() => {
  pod = new MemoryPod(A)
  pod.put('d/x.txt', 'x', 'text/plain')
})

describe('permission rules', () => {
  it('survive a round trip, with folder and contents kept apart', () => {
    const text = `${ACL_PREFIX}<#a> a acl:Authorization; acl:agentClass foaf:Agent; acl:default <./>; acl:mode acl:Read.
      <#b> a acl:Authorization; acl:agent <${ME}>, <${FRIEND}>; acl:accessTo <./>; acl:default <./>; acl:mode acl:Read, acl:Write, acl:Control.
      <#c> a acl:Authorization; acl:agentGroup <groups.ttl#team>; acl:accessTo <./>; acl:mode acl:Append.
      <#d> a acl:Authorization; acl:agent <${FRIEND}>; acl:origin <https://app.example>; acl:accessTo <./>; acl:mode acl:Read.`
    const doc = parseAcl($rdf, text, A + 'd/.acl', A + 'd/')
    expect(doc.rows).toEqual([
      row('agent', ME, ['Read', 'Write', 'Control']), row('agent', FRIEND, ['Read', 'Write', 'Control']),
      row('group', A + 'd/groups.ttl#team', ['Append'], false), row('public', '', ['Read'], true, false),
    ])
    expect(doc.other.length).toBe(5)
    const again = parseAcl($rdf, serializeAcl($rdf, doc, A + 'd/.acl', A + 'd/'), A + 'd/.acl', A + 'd/')
    expect(again.rows).toEqual(doc.rows)
    expect(again.other.length).toBe(5)
  })

  it('come from the nearest folder above until a file gets its own', async () => {
    const eff = await effectiveAcl(space(), A + 'd/x.txt')
    expect([eff.own, eff.inheritedFrom, eff.doc.rows]).toEqual([false, A, [row('agent', ME, ['Read', 'Write', 'Control'], false)]])
    const saved = await saveAcl(space(), eff, { rows: [...eff.doc.rows, row('public', '', ['Read'], false)], other: [] }, owner)
    expect(saved.own).toBe(true)
    pod.agent = null
    expect((await pod.fetch(A + 'd/x.txt')).status).toBe(200)
    pod.agent = ME
    expect((await removeOwnAcl(space(), saved, owner)).own).toBe(false)
    expect(pod.text('d/x.txt.acl')).toBeUndefined()
  })

  it('cannot lock out the owner or the person editing', async () => {
    const eff = await effectiveAcl(space(), A + 'd/')
    const refuse = async (rows: AclRow[], re: RegExp, who = owner) => {
      await expect(saveAcl(space(), eff, { rows, other: [] }, who)).rejects.toThrow(re)
    }
    await refuse([], /Nobody would keep control/)
    await refuse([row('agent', ME, ['Read', 'Write'])], /Nobody/)
    await refuse([row('agent', FRIEND, ['Control'])], /owner https:\/\/me/)
    await refuse([row('agent', ME, ['Control'], false)], /and its contents/)
    await refuse([row('agent', FRIEND, ['Control'])], /You \(/, { me: ME, owners: [] })
    await refuse([row('agent', ME, ['Control']), row('agent', 'not an address', ['Read'])], /not a web address/)
    expect(pod.text('d/.acl')).toBeUndefined()
  })

  it('accept control through a group only while that rule is unchanged', () => {
    const g = row('group', 'https://g.example/#g', ['Control'])
    const before = { rows: [row('agent', FRIEND, ['Control']), g], other: [] }
    const opts = { folder: true, me: ME, owners: [], before }
    expect(lockoutProblems({ rows: [...before.rows, row('public', '', ['Read'])], other: [] }, opts)).toEqual([])
    expect(lockoutProblems({ rows: [before.rows[0]], other: [] }, opts).join()).toMatch(/You/)
  })

  it('are not overwritten when somebody else changed them, and the root keeps its own', async () => {
    const root = await effectiveAcl(space(), A)
    await expect(removeOwnAcl(space(), root, owner)).rejects.toThrow(/root of a pod/)
    pod.put('.acl', pod.text('.acl')!)
    await expect(saveAcl(space(), root, { rows: [...root.doc.rows, row('public', '', ['Read'])], other: [] }, owner)).rejects.toThrow(/412/)
  })
})

describe('opening the file manager from elsewhere', () => {
  it('keeps the form in the address', () => {
    const p = { source: 'https://a.example/x y?z=1&b#c', action: 'move' as const, to: 'mac' as const }
    expect(readPrefill(fileManagerUri(p))).toMatchObject(p)
    expect(readPrefill('kitchen:files?action=format-disk')).toMatchObject({ action: undefined, source: undefined })
  })
})
