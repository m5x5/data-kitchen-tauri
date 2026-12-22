/** View and edit who may use a file or folder (Web Access Control). */
import { useEffect, useState } from 'preact/hooks'
import { CircleAlert, ShieldCheck, Trash2, TriangleAlert, UserPlus } from 'lucide-preact'
import { Badge, Button, Dialog, ErrorText, IconButton, Input, Muted, Pre, Spinner } from '../../ui/kit'
import { store } from '../../store'
import { effectiveAcl, lockoutProblems, MODES, removeOwnAcl, saveAcl, serializeAcl, type AclRow, type EffectiveAcl, type Mode } from '../files/engine/acl'
import { isFolder, isInside, nameOf } from '../files/engine/url'
import { forget, label } from '../files/format'
import { podSpaceFor, shortId, webIdFor, type Session } from '../files/sessions'

const HINT: Record<Mode, string> = { Read: 'View', Append: 'Add, but not change', Write: 'Change and delete', Control: 'Change these permissions' }
const NAME = { public: 'Everyone', authenticated: 'Everyone who is logged in' }

export function Permissions({ url, pod, session, onClose }: { url: string; pod: string; session: Session; onClose: () => void }) {
  const [space] = useState(() => podSpaceFor(session))
  const [acl, setAcl] = useState<EffectiveAcl | null>(null)
  const [rows, setRows] = useState<AclRow[]>([])
  const [owners, setOwners] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [add, setAdd] = useState('')
  const [group, setGroup] = useState(false)
  const [source, setSource] = useState(false)
  const folder = isFolder(url)
  const me = webIdFor(session, url)

  const show = (a: EffectiveAcl) => { setAcl(a); setRows(a.doc.rows) }
  useEffect(() => {
    let on = true
    void (async () => {
      try {
        const a = await effectiveAcl(space, url)
        const known = store.pod?.podUrl && isInside(url, store.pod.podUrl) ? [store.pod.ownerWebId] : (await space.stat(pod).catch(() => null))?.owners ?? []
        if (on) { setOwners(known.filter(Boolean)); show(a) }
      } catch (e) { if (on) setError((e as Error).message) }
    })()
    return () => { on = false }
  }, [])

  if (!acl) {
    return (
      <Dialog id="dk-permissions" title={`Permissions of ${nameOf(url)}`} icon={<ShieldCheck size={18} class="text-accent" />} onClose={onClose}>
        {error ? <ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" />Permissions cannot be shown: {error}</ErrorText> : <p class="flex items-center gap-2 text-muted" aria-live="polite"><Spinner />Loading…</p>}
      </Dialog>
    )
  }

  const next = { rows: rows.filter((r) => r.modes.length), other: acl.doc.other }
  const problems = lockoutProblems(next, { folder, me, owners, before: acl.doc })
  const dirty = JSON.stringify(next.rows) !== JSON.stringify(acl.doc.rows)
  const open = rows.find((r) => (r.who === 'public' || r.who === 'authenticated') && (r.modes.includes('Write') || r.modes.includes('Control')))
  const change = (i: number, p: Partial<AclRow>) => { setSaved(false); setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r))) }
  const append = (r: Pick<AclRow, 'who' | 'id'>) => { setSaved(false); setRows([...rows, { ...r, modes: ['Read'], self: true, contents: folder }]) }
  const act = async (fn: () => Promise<EffectiveAcl>) => {
    setBusy(true)
    setError(null)
    try { show(await fn()); setSaved(true); forget([url, acl.aclUrl]) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const has = (who: AclRow['who']) => rows.some((r) => r.who === who)

  return (
    <Dialog id="dk-permissions" class="w-170" title={`Permissions of ${nameOf(url)}`} icon={<ShieldCheck size={18} class="text-accent" />} onClose={() => { if (!busy) onClose() }}>
      <Muted class="mb-2 font-mono text-[12px] [overflow-wrap:anywhere]">{label(url)}</Muted>
      <p class="mb-2 text-base" data-acl={acl.own ? 'own' : 'inherited'}>
        {acl.own ? `This ${folder ? 'folder' : 'file'} has its own permissions.` : <>These permissions come from the folder <b>{label(acl.inheritedFrom!)}</b>. Saving gives this {folder ? 'folder' : 'file'} its own.</>}
      </p>
      <div class="max-h-[42vh] overflow-auto">
        <table class="w-full border-collapse text-base">
          <thead><tr class="text-left text-xs text-muted"><th class="py-1 font-medium">Who</th>{MODES.map((m) => <th key={m} title={HINT[m]} class="px-1.5 text-center font-medium">{m}</th>)}{folder && <th class="pl-2 font-medium">Applies to</th>}<th /></tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const name = r.who === 'public' || r.who === 'authenticated' ? NAME[r.who] : shortId(r.id)
              return (
                <tr key={i} class="border-t border-border" data-who={r.who} data-id={r.id}>
                  <td class="py-1.5 pr-2 align-middle [overflow-wrap:anywhere]" title={r.id}>{name} {r.who === 'group' && <Badge>group</Badge>} {owners.includes(r.id) ? <Badge tone="ok">owner</Badge> : r.id && r.id === me ? <Badge tone="ok">you</Badge> : null}</td>
                  {MODES.map((m) => (
                    <td key={m} class="px-1.5 align-middle">
                      <input type="checkbox" class="m-0 mx-auto block size-4 accent-accent" aria-label={`${name}: ${m} (${HINT[m]})`} disabled={busy} checked={r.modes.includes(m)}
                        onChange={(e) => change(i, { modes: MODES.filter((x) => (x === m ? (e.target as HTMLInputElement).checked : r.modes.includes(x))) })} />
                    </td>
                  ))}
                  {folder && (
                    <td class="pl-2 align-middle">
                      <select aria-label={`${name}: applies to`} class="h-7 rounded-md border border-border bg-input px-1 text-sm text-fg" disabled={busy} value={r.self && r.contents ? 'both' : r.self ? 'self' : 'contents'}
                        onChange={(e) => { const v = (e.target as HTMLSelectElement).value; change(i, { self: v !== 'contents', contents: v !== 'self' }) }}>
                        <option value="both">Folder and contents</option><option value="self">Folder only</option><option value="contents">Contents only</option>
                      </select>
                    </td>
                  )}
                  <td class="w-8 text-right align-middle"><IconButton label={`Remove ${name}`} size="icon-sm" disabled={busy} onClick={() => { setSaved(false); setRows(rows.filter((_, k) => k !== i)) }}><Trash2 size={14} /></IconButton></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {acl.doc.other.length > 0 && <Muted class="mt-2 text-sm">There are more rules here that this table cannot show, for example for single apps. They stay as they are.</Muted>}
      <form class="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (add.trim()) { append({ who: group ? 'group' : 'agent', id: add.trim() }); setAdd('') } }}>
        <Input mono class="min-w-60 flex-1" aria-label="WebID or group address" placeholder="https://… WebID or group" value={add} onInput={(e) => setAdd((e.target as HTMLInputElement).value)} />
        <label class="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={group} onChange={(e) => setGroup((e.target as HTMLInputElement).checked)} />Group</label>
        <Button type="submit" disabled={!add.trim() || busy}><UserPlus size={14} />Add</Button>
        {!has('public') && <Button disabled={busy} onClick={() => append({ who: 'public', id: '' })}>Everyone</Button>}
        {!has('authenticated') && <Button disabled={busy} onClick={() => append({ who: 'authenticated', id: '' })}>Logged in</Button>}
      </form>
      {open && <p class="mt-2.5 flex items-start gap-1.5 text-sm"><TriangleAlert size={14} class="mt-0.5 shrink-0 text-warn" />{open.who === 'public' ? 'Anybody on the internet' : 'Anybody with any Solid login'} could change or delete this.</p>}
      {problems.map((p) => <div key={p} class="dk-acl-problem mt-2"><ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" />{p}</ErrorText></div>)}
      {error && <div class="mt-2"><ErrorText><CircleAlert size={14} class="mt-0.5 shrink-0" />{error}</ErrorText></div>}
      {source && <div class="mt-2.5"><Pre>{dirty ? serializeAcl(space.rdf, next, acl.aclUrl, url) : acl.text}</Pre></div>}
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => setSource(!source)}>{source ? 'Hide' : 'Show'} source</Button>
        {acl.own && url !== pod && <Button variant="ghost" disabled={busy} title="Delete this permission file; the folder above decides again" onClick={() => void act(() => removeOwnAcl(space, acl, { me, owners }))}>Use the folder's permissions</Button>}
        <span class="flex-1 text-right text-sm text-ok" aria-live="polite">{saved && !dirty ? 'Saved' : ''}</span>
        <Button onClick={onClose} disabled={busy}>Close</Button>
        <Button variant="primary" class="dk-acl-save" disabled={busy || !!problems.length || !dirty} onClick={() => void act(() => saveAcl(space, acl, next, { me, owners }))}>{busy ? 'Saving…' : 'Save'}</Button>
      </div>
    </Dialog>
  )
}
