// Checks of e2e/scenarios/60-archive.json, run inside the app window. Drags come from dragsim.m.
import { SHARE, shareOf } from './_share.mjs'

/** The stand-in, on a free port. 47800 may be the user's own Pod Archive. */
const A = new URL(import.meta.url).origin
const ROOT = `${A}/out/${SHARE}/`
const dk = window.dk
const pod = (url, init) => dk.routedFetch(url, init)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok, what) => { if (!ok) throw new Error(what) }
async function until(fn, what, ms = 12000) {
  const t = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t > ms) throw new Error(`timed out: ${what}`)
    await sleep(100)
  }
}
const stand = (patch) => fetch(`${A}/_test`, patch ? { method: 'POST', body: JSON.stringify(patch) } : {}).then((r) => r.json())
const reset = (patch = {}) => stand({ state: 'waiting', autoAccept: false, title: 'my notes', claimKey: null, damaged: null, missing: [], rules: 'inherited', rulesUnknown: [], listed: null, slow: 0, share: {}, received: {}, calls: [], headers: [], finished: null, aborted: false, failPut: null, ...patch })

function deep(sel, root = document) {
  const hit = root.querySelector(sel)
  if (hit) return hit
  for (const el of root.querySelectorAll('*')) {
    const f = el.shadowRoot && deep(sel, el.shadowRoot)
    if (f) return f
  }
  return null
}
const row = (url) => until(() => deep(`li[about="<${url}>"]`, dk.tabs.current.wrap), `row ${url}`)
const middle = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] }
let n = Date.now() % 1e6
async function drag(command) {
  const id = ++n
  ;(window.__drag ??= []).push({ id, ...command })
  return until(() => window.__dragDone?.[id], 'the drag simulator', 15000)
}
/** A picture of the web view itself; the runner's screenshots need an unlocked screen. */
export const shot = async (name) => { const r = await drag({ snap: name }); check(r.saved, `no picture: ${r.error}`); return r.saved }
const cards = () => [...document.querySelectorAll('.dk-transfer')]
const clear = () => cards().forEach((c) => c.querySelector('[aria-label=Dismiss]')?.click())
const card = (state) => until(() => cards().find((c) => c.dataset.state === state), `a card "${state}"`)
const button = (c, name) => [...c.querySelectorAll('button')].find((b) => b.textContent.trim() === name || b.getAttribute('aria-label') === name)
const words = (c) => c.innerText.replace(/\s+/g, ' ')
/** The open question; answered with a real mouse click. */
async function answer(name, look) {
  const c = await card('asking')
  const text = words(c)
  await look?.(c, text)
  await drag({ click: middle(button(c, name)) })
  return text
}
const sent = (s) => s.calls.filter((c) => /^(PUT|POST) \/in\//.test(c) && !c.endsWith('/abort'))
const seen = []
for (const type of ['dragstart', 'dragenter', 'dragleave', 'dragover', 'drop', 'dragend']) {
  window.addEventListener(type, (e) => { if (seen.at(-1)?.type !== type) seen.push({ type, trusted: e.isTrusted, effect: e.dataTransfer.dropEffect, types: [...e.dataTransfer.types] }) }, true)
}
const put = async (url, body, type = 'text/turtle') => {
  const r = await pod(url, { method: 'PUT', headers: { 'content-type': type }, body })
  check(r.ok, `setup PUT ${url} ${r.status}`)
}
const rules = (subject, who) => `@prefix acl: <http://www.w3.org/ns/auth/acl#>. <#r> a acl:Authorization; ${who}; acl:accessTo <${subject}>; ${subject.endsWith('/') ? `acl:default <${subject}>;` : ''} acl:mode acl:Read, acl:Write, acl:Control .`
/** Every request of the page while fn runs, and whether an account's login was used for it. */
const reads = async (fn) => {
  const real = window.fetch, send = dk.accounts.send, urls = []
  window.fetch = (i, x) => { const h = new Headers(x?.headers ?? (i instanceof Request ? i.headers : undefined)); urls.push({ method: String(x?.method ?? i?.method ?? 'GET').toUpperCase(), url: String(i?.url ?? i), login: h.has('authorization') || h.has('dpop') }); return real(i, x) }
  dk.accounts.send = function (a, i, x) { urls.push({ method: String(x?.method ?? i?.method ?? 'GET').toUpperCase(), url: String(i?.url ?? i), login: true }); return send.call(this, a, i, x) }
  try { await fn() } finally { window.fetch = real; delete dk.accounts.send }
  return urls
}

/** A remembered login at the local test provider (the accounts feature's own form). */
export async function login(webId, who = 'test') {
  const q = (s) => until(() => document.querySelector(s), s, 20000)
  dk.tabs.go('kitchen:accounts')
  ;(await q('.dk-add-account')).click()
  await q('#dk-remember-password')
  await window.__TAURI_INTERNALS__.invoke('e2e_fill_account', { who, email: '#dk-remember-email', password: '#dk-remember-password' })
  await until(() => document.querySelector('#dk-remember-password').value.length > 8, 'typed')
  ;(await q('#dk-remember-submit')).click()
  await until(() => dk.accounts.get(webId)?.status === 'ready', 'login', 30000)
  return dk.store.auth.webId
}

export async function logout() {
  for (const a of dk.accounts.list()) if (a.rememberedId) await dk.accounts.signOut(a.rememberedId)
  await until(() => !dk.accounts.active(), 'signed out')
}

export async function setup(POD) {
  const me = `acl:agent <${dk.store.auth.webId}>`
  const E = `${POD}archive-e2e/`
  await put(`${E}readme.txt`, 'temporary', 'text/plain')
  await put(`${E}.acl`, rules(E, me))
  await put(`${E}private/a.ttl`, '<#a> <http://www.w3.org/2000/01/rdf-schema#label> "A" .')
  await put(`${E}private/deep/er/b.txt`, 'b', 'text/plain')
  await put(`${E}private/.acl`, rules(`${E}private/`, me))
  await put(`${E}private/a.ttl.acl`, rules(`${E}private/a.ttl`, me))
  await put(`${E}target/keep.txt`, 'here before', 'text/plain')
  check((await fetch(`${E}private/a.ttl`)).status === 401, 'the folder is not private')
  return 'ready'
}

/** Is port 47800 closed for this app, and would somebody notice? Tried on another port with the same rules. */
export async function guarded() {
  await until(() => window.__dragRules, 'the block on port 47800')
  const c = await (await fetch(`${A}/_canary`)).json()
  check(c.works, 'the canary does not count')
  const page = await fetch(`http://127.0.0.1:${c.port}/`).then(() => 'reached', () => 'blocked')
  const after = await (await fetch(`${A}/_canary`)).json()
  check(page === 'blocked' && after.others === 0, JSON.stringify({ page, after }))
  return 'the page cannot reach it'
}

export async function reach() {
  const r = await fetch(`${A}/`)
  return `${location.origin} -> ${A}: ${r.status} ${(await r.json()).app}`
}

export async function mashlibData(POD) {
  await reset()
  seen.length = 0
  const r = await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), end: 'copy' })
  check(r.began, 'no drag began')
  check(r.text === `${POD}archive-e2e/private/`, `dragged ${JSON.stringify(r)}`)
  await until(() => seen.some((e) => e.type === 'dragend'), 'dragend')
  check(seen.every((e) => e.trusted), 'untrusted events')
  const s = await stand()
  check(s.offered.url === `${POD}archive-e2e/private/` && s.offered.title === 'Solid folder', 'offer')
  await sleep(5500)
  check(cards().length === 0, 'something is shown although the archive did not take it')
  return JSON.stringify({ url: r.url, pasteboard: r.types, events: seen.map((e) => `${e.type}:${e.effect}`) })
}

export async function cancelled(POD) {
  await reset({ autoAccept: true })
  const urls = await reads(async () => { await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), end: 'none' }); await sleep(1500) })
  const s = await stand()
  check(s.calls.join() === 'POST /offer', `calls ${s.calls}`)
  check(!urls.some((u) => u.url.startsWith(POD)), 'the pod was read')
  return s.calls.join()
}

export async function insideDrop(POD) {
  await reset({ autoAccept: true })
  seen.length = 0
  await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), to: middle(await row(`${POD}archive-e2e/target/`)) })
  await sleep(1500)
  const s = await stand()
  check(s.calls.join() === 'POST /offer', `calls ${s.calls}`)
  return seen.map((e) => `${e.type}:${e.effect}`).join(' ')
}

const sendPrivate = async (POD) => drag({ from: middle(await row(`${POD}archive-e2e/private/`)), end: 'copy' })

export async function sendFolder(POD) {
  await reset({ autoAccept: true })
  clear()
  let text
  const urls = await reads(async () => {
    await sendPrivate(POD)
    text = await answer('Send', async (c) => {
      button(c, 'Send').click() // a script's click
      button(c, 'Send').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
      await sleep(800)
      check(c.isConnected && c.dataset.state === 'asking', 'a script answered the question')
      const s = await stand()
      check(sent(s).length === 0 && Object.keys(s.received).length === 0, `sent before the answer: ${s.calls}`)
      await shot('archive-ask-send')
    })
    await card('done')
  })
  check(text.startsWith('Send private, 2 files, to the program on this Mac that calls itself Pod Archive?'), text)
  const s = await stand()
  check(Object.keys(s.received).sort().join() === '.acl,a.ttl,a.ttl.acl,deep/er/b.txt', `received ${Object.keys(s.received)}`)
  check(s.finished === 4, 'not finished')
  const withLogin = [...new Set(urls.filter((u) => u.login).map((u) => new URL(u.url).origin))]
  check(withLogin.join() === new URL(POD).origin, `login sent to ${withLogin}`)
  check(!s.headers.flat().some((h) => /^(authorization|dpop|cookie)$/.test(h)), 'the archive got a login header')
  return `login went to ${withLogin} only; ${words(await card('done'))}`
}

export async function sendDeclined(POD) {
  await reset({ autoAccept: true })
  clear()
  await sendPrivate(POD)
  await answer('Cancel')
  const c = await card('failed')
  await sleep(300)
  const s = await stand()
  check(sent(s).length === 0 && s.aborted, `calls ${s.calls}`)
  return words(c)
}

export async function sendFails(POD) {
  clear()
  await reset({ autoAccept: true, failPut: 'deep/' })
  await sendPrivate(POD)
  await answer('Send')
  const c = await card('failed')
  check((await stand()).aborted, 'not aborted')
  return words(c)
}

/** With a key file: no question for the real one, no way around the proof for any other. */
export async function proofOut(POD) {
  const out = []
  clear()
  await reset({ autoAccept: true, keyFile: 'good' })
  await sendPrivate(POD)
  await card('done')
  let s = await stand()
  check(s.finished === 4 && s.offered.title === 'private' && s.calls[0] === 'POST /hello', `calls ${s.calls}`)
  for (const [how, text] of [['other', 'could not prove'], ['open', 'Other users'], ['link', 'is a link']]) {
    clear()
    await reset({ autoAccept: true, keyFile: how })
    await sendPrivate(POD)
    const c = await card('failed')
    s = await stand()
    check(words(c).includes(text), `${how}: ${words(c)}`)
    check(!s.calls.some((x) => /offer|\/in\//.test(x)), `${how}: ${s.calls}`)
    if (how === 'other') await shot('archive-not-proven')
    out.push(words(c))
  }
  clear()
  await reset({ autoAccept: true, keyFile: 'good', claimKey: 'ee'.repeat(32) })
  await sendPrivate(POD)
  await card('failed')
  check(sent(await stand()).length === 0, 'sent although the drop was not proven')
  return out.join(' | ')
}

export async function proofIn(POD) {
  const T = `${POD}archive-e2e/target/`
  const at = async () => middle(await row(T))
  const out = []
  clear()
  await reset({ keyFile: 'good', title: 'proven', slow: 70000, share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: await at() })
  // WebKit must not give up while the archive is still checking.
  await until(() => cards().some((c) => words(c).includes('Pod Archive is checking the files')), 'the checking text')
  await until(() => cards().some((c) => c.dataset.state === 'done'), 'a slow list', 100000)
  check((await (await pod(`${T}proven/a.txt`)).text()) === 'a', 'a.txt')
  clear()
  await reset({ title: 'hurt', damaged: ['deep/b%20%E2%80%AEc.txt'], share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: await at() })
  let c = await card('failed')
  check(words(c).includes('nothing was copied') && !c.querySelector('a') && !c.innerText.includes('\u202e'), words(c))
  check((await pod(`${T}hurt/`)).status === 404, 'something was written')
  await shot('archive-damaged')
  out.push(words(c))
  clear()
  await reset({ title: 'rest', missing: ['b.txt'], share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: await at() })
  c = await card('partial')
  await shot('archive-missing')
  out.push(words(c))
  clear()
  await reset({ keyFile: 'other', title: 'false', share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: await at() })
  c = await card('failed')
  check(words(c).includes('could not prove'), words(c))
  check((await pod(`${T}false/`)).status === 404, 'something was written')
  await reset({ keyFile: 'absent' })
  return out.join(' | ')
}

/** Others can read the target: asked first, and no means that nothing is written. */
export async function publicTarget(POD) {
  clear()
  const T = `${POD}archive-e2e/open/`
  const me = `acl:agent <${dk.store.auth.webId}>`
  await put(`${T}x.txt`, 'x', 'text/plain')
  await put(`${T}.acl`, `${rules(T, me)} <#p> a acl:Authorization; acl:agentClass <http://xmlns.com/foaf/0.1/Agent>; acl:accessTo <${T}>; acl:default <${T}>; acl:mode acl:Read .`)
  await dk.tabs.show(dk.tabs.current, `${POD}archive-e2e/`, { reload: true })
  await reset({ title: 'secret', share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: middle(await row(T)) })
  const text = await answer('Cancel', () => shot('archive-ask-public'))
  await card('failed')
  check(text.includes(T) && text.includes('can be read by everyone') && text.includes('takes on those of open'), text)
  check((await pod(`${T}secret/`)).status === 404, 'something was written')
  // The archive does not know who could read it: said in the result, and the card stays.
  clear()
  await reset({ keyFile: 'good', title: 'foreign', rules: 'unknown', share: shareOf(ROOT, { 'a.txt': 'a' }) })
  await drag({ url: ROOT, to: middle(await row(T)) })
  await answer('Copy')
  const c = await card('done')
  check(words(c).includes('does not know the original access rules') && words(c).includes('read by everyone'), words(c))
  await shot('archive-unknown-rules')
  await sleep(8500)
  check(c.isConnected, 'the warning went away by itself')
  clear()
  await reset({ title: 'mixed', rulesUnknown: ['deep/b%20%E2%80%AEc.txt'], share: shareOf(ROOT, { 'a.txt': 'a', 'deep/b%20%E2%80%AEc.txt': 'b' }) })
  await drag({ url: ROOT, to: middle(await row(T)) })
  await answer('Copy')
  const some = await card('done')
  check(words(some).includes('of the items listed below') && words(some).includes('deep/b \ufffdc.txt') && !some.querySelector('a'), words(some))
  await shot('archive-unknown-rules-some')
  await reset({ keyFile: 'absent' })
  return text
}

/** A folder "profile" with a card, dropped on the pod: the card that is there stays byte for byte. */
export async function profileCard(POD) {
  clear()
  const CARD = `${POD}profile/card`
  if ((await pod(CARD)).status === 404) await put(CARD, `<#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://login.example/> ; <http://www.w3.org/ns/pim/space#storage> <${POD}> .`)
  const read = async (u) => { const r = await pod(u, { headers: { accept: 'text/turtle' } }); return `${r.status} ${r.headers.get('etag')} ${r.ok ? await r.text() : ''}` }
  const before = [await read(CARD), await read(`${CARD}.acl`)]
  dk.tabs.go(POD)
  await row(`${POD}profile/`)
  await reset({ title: 'profile', share: shareOf(ROOT, { card: '<{root}card#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <https://evil.example/> .', 'card.acl': rules('{root}card', 'acl:agentClass <http://xmlns.com/foaf/0.1/Agent>'), 'archive-e2e.txt': 'o' }) })
  const box = dk.tabs.current.outline.getBoundingClientRect()
  await drag({ url: ROOT, to: [box.right - 12, Math.min(box.bottom, innerHeight) - 12] })
  await answer('Copy')
  const c = await until(() => cards().find((x) => ['done', 'failed'].includes(x.dataset.state)), 'a result')
  check((await (await pod(`${POD}profile/archive-e2e.txt`)).text()) === 'o', 'nothing was copied, so this shows nothing')
  const after = [await read(CARD), await read(`${CARD}.acl`)]
  check(after.join() === before.join(), 'the card or its rules changed')
  return `${before[0].length} characters unchanged; ${words(c)}`
}

/**
 * A file dropped where none may go. The page says "none", but wry tells macOS "copy" in any case (its
 * drag_drop.rs), so the drop arrives and has to be refused: no card, no write, no other page.
 */
async function refused(name, to) {
  const effects = []
  const at = location.href
  const own = Object.getOwnPropertyDescriptor(DataTransfer.prototype, 'dropEffect')
  Object.defineProperty(DataTransfer.prototype, 'dropEffect', { ...own, set(v) { effects.push(v); own.set.call(this, v) } })
  const urls = await reads(async () => { await drag({ file: 'file', to }); await sleep(500) }).finally(() => Object.defineProperty(DataTransfer.prototype, 'dropEffect', own))
  check(effects.length > 0 && effects.every((e) => e === 'none'), `${name} offers to take a file: ${effects}`)
  check(cards().length === 0, `${name} took a file`)
  check(urls.every((u) => u.url.startsWith('ipc:') || /^(GET|HEAD)$/.test(u.method)), `${name}: ${JSON.stringify(urls)}`)
  check(location.href === at && window.dk === dk, `${name}: the window opened the file`)
  await until(() => document.body.innerText.includes('Drop files on a folder of your pod.'), `${name}: the reason`)
}

/** From Finder: no upload before the answer, none after no, only into the folder in the question, and the window stays. */
export async function finderDrop(POD) {
  clear()
  const at = location.href
  const page = async () => { const b = dk.tabs.current.outline.getBoundingClientRect(); return [b.right - 12, Math.min(b.bottom, innerHeight) - 12] }
  const A = `${POD}archive-e2e/target/`
  const B = `${POD}archive-e2e/private/`
  const file = 'from%20finder.txt'
  dk.tabs.go(A)
  await row(`${A}keep.txt`)
  await until(async () => (await reads(() => sleep(1500))).length === 0, 'a quiet page', 30000)
  let text
  const urls = await reads(async () => {
    const r = await drag({ file: 'file', to: await page() })
    check(r.performed, `the drop did not arrive: ${JSON.stringify({ r, seen })}`)
    text = await answer('Cancel', async () => { await sleep(800); await shot('archive-ask-upload') })
    await sleep(800)
  })
  check(text.startsWith('Upload from finder.txt into target?') && text.includes(A), text)
  // ipc: is the way to the app's own native side; what it asks of the pod is in the list as well.
  check(urls.every((u) => u.url.startsWith('ipc:') || /^(GET|HEAD)$/.test(u.method)), `written without an answer: ${JSON.stringify(urls)}`)
  check((await pod(A + file)).status === 404, 'uploaded after a no')
  clear()
  // A folder that everyone can read (made by publicTarget): said in the question.
  await drag({ file: 'file', to: await page() })
  await answer('Cancel', async (c, words) => check(!words.includes('can be read by'), words))
  clear()
  dk.tabs.go(`${POD}archive-e2e/`)
  await drag({ file: 'file', to: middle(await row(`${POD}archive-e2e/open/`)) })
  await answer('Cancel', async (c, words) => { check(words.includes('Files in open can be read by everyone'), words); await shot('archive-ask-upload-public') })
  clear()
  dk.tabs.go(A)
  await row(`${A}keep.txt`)
  await drag({ file: 'folder', to: await page() })
  await sleep(500)
  check(cards().length === 0, 'a folder was accepted')
  // Everything outside a folder: tab strip, address field, the rest of the toolbar.
  const field = document.querySelector('#dk-chrome input')
  const value = field?.value
  const bar = document.getElementById('dk-chrome').getBoundingClientRect()
  const places = { tabs: [bar.right - 200, bar.top + 12], menus: [bar.left + bar.width * 0.6, bar.bottom - 8] }
  if (field) places.address = middle(field)
  for (const [name, to] of Object.entries(places)) {
    await refused(name, to)
    check(field?.value === value && location.href === at && window.dk === dk, `${name}: the window or the address changed`)
  }
  // Asked about A, then on to B: the file still goes to A.
  await drag({ file: 'file', to: await page() })
  await answer('Upload', async (c) => {
    dk.tabs.go(B)
    await row(`${B}a.ttl`)
    check(words(c).includes(A), 'the question changed')
  })
  const c = await card('done')
  check((await (await pod(A + file)).text()) === 'from Finder', 'other content')
  check((await pod(B + file)).status === 404, 'the file is in the folder that was opened later')
  check(words(c).includes(A), words(c))
  await shot('archive-uploaded')
  check(location.href === at && window.dk === dk, 'the window navigated')
  dk.tabs.go(`${POD}archive-e2e/`)
  await row(A)
  return text
}

/** The photo of a contact: SolidOS takes the file, but writes only after a yes to the full address. */
export async function contactPhoto(POD) {
  clear()
  const P = `${POD}archive-e2e/person/`
  // An organization: SolidOS shows a person's contact page only inside an address book.
  await put(`${P}index.ttl`, '<#this> a <http://www.w3.org/2006/vcard/ns#Organization>; <http://www.w3.org/2006/vcard/ns#fn> "Test Club" .')
  dk.tabs.go(`${P}index.ttl#this`)
  const photo = () => until(() => { const e = deep('img.mugshotImage', dk.tabs.current.wrap); return e?.getBoundingClientRect().width > 4 && e }, 'the contact photo', 20000)
  const before = await (await pod(`${P}index.ttl`)).text()
  await photo()
  await refused('the page beside the photo', [innerWidth - 12, innerHeight - 12])
  await drag({ file: 'image', to: middle(await photo()) })
  const text = await answer('Cancel', async () => { await sleep(500); await shot('archive-ask-photo') })
  check(text.includes(`${P}face.png`), text)
  await sleep(500)
  check((await pod(`${P}face.png`)).status === 404, 'uploaded after a no')
  check((await (await pod(`${P}index.ttl`)).text()) === before, 'the contact changed after a no')
  clear()
  await drag({ file: 'image', to: middle(await photo()) })
  await answer('Upload')
  await card('done')
  check((await pod(`${P}face.png`)).ok, 'no photo in the pod')
  await until(async () => (await (await pod(`${P}index.ttl`)).text()).includes('face.png'), 'the photo in the contact')
  await sleep(500)
  await shot('archive-photo')
  dk.tabs.go(`${POD}archive-e2e/`)
  await row(`${POD}archive-e2e/target/`)
  return text
}

export async function scripted(POD) {
  clear()
  await reset({ autoAccept: true })
  const el = await row(`${POD}archive-e2e/private/`)
  const data = new DataTransfer()
  el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, composed: true, dataTransfer: data }))
  el.dispatchEvent(new DragEvent('dragend', { bubbles: true, composed: true, dataTransfer: data }))
  const share = new DataTransfer()
  share.setData('text/uri-list', ROOT)
  el.dispatchEvent(new DragEvent('drop', { bubbles: true, composed: true, cancelable: true, dataTransfer: share }))
  await sleep(1200)
  check((await stand()).calls.length === 0, 'a script reached the archive')
  check(cards().length === 0, 'a script started a copy')
}

export async function webLink() {
  await reset({ autoAccept: true })
  const a = document.createElement('a')
  a.href = 'https://www.example.org/page'
  a.textContent = 'an ordinary web link, long enough to drag'
  a.style.cssText = 'display:block;padding:12px;width:400px'
  dk.tabs.current.outline.prepend(a)
  await sleep(200)
  const r = await drag({ from: middle(a), end: 'copy' })
  await sleep(500)
  a.remove()
  check(r.began, 'no drag began')
  check((await stand()).calls.length === 0, 'a web link was offered')
  return `${r.url || r.text}`
}

export async function hover(POD) {
  const to = middle(await row(`${POD}archive-e2e/target/`))
  let framed = false
  // Not a timer: WebKit slows those down while the window is not visible (locked screen).
  const watch = new MutationObserver(() => { framed ||= !!document.querySelector('.dk-drop-frame') })
  watch.observe(document.getElementById('dk-overlay'), { childList: true })
  seen.length = 0
  const r = await drag({ url: `${A}/not-a-share`, to })
  watch.disconnect()
  check(r.op === 1, `not a copy: ${r.op}`)
  check(framed, `no frame while hovering: ${JSON.stringify({ r, seen })}`)
  check(!document.querySelector('.dk-drop-frame'), 'the frame stays')
}

export async function dropOnRow(POD, name = 'my notes') {
  clear()
  const T = `${POD}archive-e2e/target/`
  await reset({ title: name, share: shareOf(ROOT, { 'a.ttl': '<{root}a.ttl#x> <http://www.w3.org/2000/01/rdf-schema#seeAlso> <{root}deep/b.txt> .', 'deep/b.txt': 'b', 'a.ttl.acl': rules('{root}a.ttl', 'acl:agent <https://old.example/#me>') }) })
  const r = await drag({ url: ROOT, to: middle(await row(T)) })
  check(r.performed, `the drop did not arrive: ${JSON.stringify({ r, seen })}`)
  const text = await answer('Copy', async () => { await sleep(300); check((await pod(`${T}${encodeURIComponent(name)}/`)).status === 404, 'written before the answer'); await shot(`archive-ask-in-${name.replace(' ', '-')}`) })
  check(text.includes('1 access rule comes along, 1 of them for other readers'), text)
  const c = await card('done')
  const at = `${T}${encodeURIComponent(name)}/`
  check((await (await pod(`${at}deep/b.txt`)).text()) === 'b', 'b.txt')
  check((await (await pod(`${at}a.ttl`)).text()).includes('deep/b.txt'), 'a.ttl')
  check((await (await pod(`${at}a.ttl.acl`)).text()).includes(dk.store.auth.webId), 'the owner lost control')
  return c.innerText.replace(/\s+/g, ' ')
}

export async function dropOnPage(POD) {
  clear()
  const T = `${POD}archive-e2e/`
  await put(`${T}back/old.txt`, 'mine', 'text/plain')
  await reset({ title: 'back', share: shareOf(ROOT, { 'old.txt': 'from the archive', 'new.txt': 'new', 'old.txt.acl': rules('{root}old.txt', 'acl:agentClass <http://xmlns.com/foaf/0.1/Agent>'), '.acl': rules('{root}', 'acl:agentClass <http://xmlns.com/foaf/0.1/Agent>') }) })
  const box = dk.tabs.current.outline.getBoundingClientRect()
  await drag({ url: ROOT, to: [box.right - 12, Math.min(box.bottom, innerHeight) - 12] })
  await answer('Copy')
  const c = await card('done')
  check((await (await pod(`${T}back/old.txt`)).text()) === 'mine', 'an existing file was replaced')
  check((await (await pod(`${T}back/new.txt`)).text()) === 'new', 'new.txt')
  check((await fetch(`${T}back/old.txt`)).status === 401, 'an old rule opened an existing file')
  await row(`${T}back/`)
  return c.innerText.replace(/\s+/g, ' ')
}

/** Rules that name a group in people.ttl, while the target has another people.ttl: they must not apply. */
export async function groupFile(POD) {
  clear()
  const T = `${POD}archive-e2e/target/`
  const team = (who) => `<#team> a <http://www.w3.org/2006/vcard/ns#Group>; <http://www.w3.org/2006/vcard/ns#hasMember> <${who}> .`
  await put(`${T}team/people.ttl`, team('https://mallory.example/#me'))
  await reset({ title: 'team', share: shareOf(ROOT, { 'secret.txt': 's', 'people.ttl': team('https://ann.example/#me'), 'secret.txt.acl': rules('{root}secret.txt', 'acl:agentGroup <{root}people.ttl#team>') }) })
  await drag({ url: ROOT, to: middle(await row(T)) })
  await answer('Copy')
  const c = await card('failed')
  await shot('archive-group-file')
  check(words(c).includes('the target already has another file there'), words(c))
  for (const f of ['secret.txt', 'secret.txt.acl']) check((await pod(`${T}team/${f}`)).status === 404, `${f} was written`)
  check((await (await pod(`${T}team/people.ttl`)).text()).includes('mallory'), 'people.ttl was changed')
  return words(c)
}

export async function halfway(POD) {
  clear()
  const share = shareOf(ROOT, { 'one.txt': '1', 'two.txt': '2' })
  share[`/out/${SHARE}/two.txt`] = ['text/plain', '', 500]
  await reset({ title: 'half', share })
  await drag({ url: ROOT, to: middle(await row(`${POD}archive-e2e/target/`)) })
  const c = await card('failed')
  check((await (await pod(`${POD}archive-e2e/target/half/one.txt`)).text()) === '1', 'one.txt')
  return c.innerText.replace(/\s+/g, ' ')
}

export async function foreignShare(POD) {
  clear()
  await reset()
  const before = (await stand()).calls.length
  for (const url of [`http://127.0.0.1:9/out/${SHARE}/`, `${A.replace('127.0.0.1', 'localhost')}/out/${SHARE}/`, `${A}/out/${SHARE}/../../x/`]) {
    await drag({ url, to: middle(await row(`${POD}archive-e2e/target/`)) })
  }
  await sleep(500)
  check(cards().length === 0, 'a copy started')
  check((await stand()).calls.length === before, 'the archive was asked')
}

export async function mashlibDrop(POD) {
  const box = document.createElement('div')
  box.style.cssText = 'width:300px;height:60px;border:1px solid'
  dk.tabs.current.outline.prepend(box)
  let got = null
  dk.mash.UI.widgets.makeDropTarget(box, (uris) => { got = uris })
  await sleep(200)
  await drag({ url: 'https://www.example.org/thing', to: middle(box) })
  await sleep(200)
  const outside = JSON.stringify(got)
  got = null
  await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), to: middle(box) })
  await sleep(200)
  box.remove()
  check(outside.includes('https://www.example.org/thing'), `from outside: ${outside}`)
  check(got?.[0] === `${POD}archive-e2e/private/`, `from a row: ${JSON.stringify(got)}`)
  return outside
}

export async function strayDrop() {
  const at = location.href
  await drag({ url: `${A}/stray`, to: middle(document.getElementById('dk-chrome')) })
  await sleep(800)
  check(location.href === at && window.dk === dk, 'the window navigated')
}

export async function tabOrder() {
  dk.tabs.open('kitchen:help', { background: true })
  await sleep(400)
  const before = dk.tabs.tabs.map((t) => t.id)
  const t = [...document.querySelectorAll('.dk-tab')]
  await drag({ from: middle(t[0]), to: middle(t[1]) })
  await sleep(300)
  const now = dk.tabs.tabs.map((x) => x.id)
  check(now[0] === before[1] && now[1] === before[0], `order ${now} before ${before}`)
  return 'reordered'
}

export async function withoutLogin(POD) {
  clear()
  await reset({ title: 'intruder', share: shareOf(ROOT, { 'a.txt': 'a' }) })
  const box = dk.tabs.current.outline.getBoundingClientRect()
  await row(`${POD}public/README.txt`)
  // The folder view is still reading its files after it is drawn: wait until that is over.
  await until(async () => (await reads(() => sleep(1500))).length === 0, 'a quiet page', 30000)
  const urls = await reads(async () => {
    await drag({ url: ROOT, to: [box.right - 12, Math.min(box.bottom, innerHeight) - 12] })
    await card('failed')
  })
  check(!urls.some((u) => u.url.startsWith(POD)), `the pod was contacted: ${JSON.stringify(urls)}`)
  check((await stand()).calls.length === 0, 'the archive was asked')
  check((await fetch(`${POD}public/intruder/`)).status !== 200, 'something was written')
  return (await card('failed')).innerText.replace(/\s+/g, ' ')
}

// With the real Pod Archive (run-real.sh). `R` is its address; the stand-in only serves this file.
/** The archive answers this page and proves itself with the key of its test folder. */
export async function realProof(R) {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const port = await invoke('archive_port')
  check(`http://127.0.0.1:${port}` === R && port !== 47800, `port ${port}`)
  const about = await (await fetch(`${R}/`)).json()
  check(about.app === 'pod-archive', JSON.stringify(about))
  const nonce = await invoke('archive_nonce')
  check(nonce, 'no key')
  const r = await fetch(`${R}/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonce }) })
  check(r.ok, `/hello: ${r.status}`)
  check(await invoke('archive_prove', { fields: ['pod-archive/1', 'hello', String(port), nonce], proof: (await r.json()).proof }), 'the proof is wrong')
  return `Pod Archive ${about.version} proved itself`
}

/** Pod Archive Test must be logged out, or logged in to the provider of this run. Before the first drag. */
export async function noOtherLogin(provider) {
  const { refusal } = await (await fetch(`${A}/_login`, { method: 'POST', body: JSON.stringify({ provider }) })).json()
  check(!refusal, `STOP: ${refusal}`)
  return 'Pod Archive Test has no login to another pod'
}

/** Dropped somewhere else: the real archive is told, and must neither get nor claim anything. */
export async function realOffer(POD, R) {
  clear()
  performance.clearResourceTimings()
  await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), end: 'copy' })
  const asked = () => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(R))
  await until(() => asked().some((u) => /\/offer\/[^/?]+$/.test(u)), 'a question about the offer')
  await sleep(6000) // longer than the client waits for somebody to accept
  check(cards().length === 0, cards().map(words).join())
  check(!asked().some((u) => u.includes('/in/')), 'something was uploaded')
  return [...new Set(asked().map((u) => u.slice(R.length).replace(/[\w-]{16,}/g, '…')))].join(' ')
}

/** The app has another key than the real archive: it must not even learn the address of the folder. */
export async function realWrongKey(POD, R) {
  clear()
  performance.clearResourceTimings()
  await drag({ from: middle(await row(`${POD}archive-e2e/private/`)), end: 'copy' })
  const c = await card('failed')
  check(words(c).includes('could not prove'), words(c))
  await sleep(1500)
  const asked = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(R)).map((u) => u.slice(R.length))
  check(asked.includes('/hello'), `the archive was not asked: ${asked}`)
  check(asked.every((u) => u === '/hello' || u === '/'), `more than a question for proof: ${asked}`)
  await shot('archive-real-wrong-key')
  return `${asked.join(' ')} | ${words(c)}`
}

// ---- Copies between the two real apps (run-real.sh with COPIES=1)

const real = async (command, args = {}) => {
  const r = await fetch(`${A}/_real`, { method: 'POST', body: JSON.stringify({ command, args }) })
  const text = await r.text()
  check(r.ok, `${command}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}
let other = null
/** Status for the owner, the second test account and somebody without a login. */
const access = async (url) => [
  (await pod(url, { cache: 'no-store' })).status,
  (await dk.accounts.send(dk.accounts.get(other), url, { cache: 'no-store' })).status,
  (await fetch(url, { cache: 'no-store' })).status,
].join(' ')
const expectAccess = async (url, want) => { const is = await access(url); check(is === want, `${url}: owner, other, nobody: ${is} instead of ${want}`) }
const textOf = async (url) => { const r = await pod(url, { cache: 'no-store' }); check(r.ok, `${url}: ${r.status}`); return r.text() }
const acl = (subject, ...who) => `@prefix acl: <http://www.w3.org/ns/auth/acl#>. <#me> a acl:Authorization; acl:agent <${dk.store.auth.webId}>; acl:accessTo <${subject}>; ${subject.endsWith('/') ? `acl:default <${subject}>;` : ''} acl:mode acl:Read, acl:Write, acl:Control .\n`
  + who.map((w, i) => `<#r${i}> a acl:Authorization; ${w}; acl:accessTo <${subject}>; ${subject.endsWith('/') ? `acl:default <${subject}>;` : ''} acl:mode acl:Read .`).join('\n')
const team = (who) => `<#team> a <http://www.w3.org/2006/vcard/ns#Group>; <http://www.w3.org/2006/vcard/ns#hasMember> <${who}> .`
/** The middle of `child` in `folder`, once SolidOS has stopped drawing: a press on a row that is replaced becomes a click. */
async function open(folder, child) {
  dk.tabs.go(folder)
  for (let el = await row(child), t = Date.now(); ; ) {
    await sleep(100)
    const now = await row(child)
    if (now !== el) { el = now; t = Date.now() }
    if (Date.now() - t > 700) return middle(el)
  }
}
/** The result card; a question on the way is answered with Copy. */
async function settled() {
  const last = () => cards().find((c) => ['done', 'partial', 'failed'].includes(c.dataset.state))
  const c = await until(() => last() || cards().find((x) => x.dataset.state === 'asking'), 'a result', 60000)
  if (c.dataset.state !== 'asking') return c
  await answer('Copy')
  return until(last, 'a result after the question', 60000)
}
async function toArchive(folder, url) {
  clear()
  const from = await open(folder, url)
  const before = (await real('items')).map((i) => i.id)
  const r = await drag({ from, end: 'copy' })
  check(r.began, `the drag did not begin: ${JSON.stringify(r)}`)
  await until(() => real('accept_offer', { url }), 'the offer in Pod Archive', 5000)
  return async () => (await real('items')).find((i) => !before.includes(i.id))
}
async function archived(folder, url) {
  const item = await toArchive(folder, url)
  const c = await settled()
  check(c.dataset.state === 'done', words(c))
  const i = await item()
  check(i?.state === 'ready' && i.root === url, JSON.stringify(i))
  return i
}
async function dropShare(item, parent, target) {
  clear()
  const url = await real('create_share', { item: item.id, path: '' })
  await drag({ url, to: await open(parent, target) })
}

export async function realSetup(POD, webId) {
  other = webId
  const R = `${POD}archive-e2e/real/`, T = `${R}src/trip/`
  const may = `acl:agent <${other}>`
  await put(`${T}a.ttl`, '<#a> <http://www.w3.org/2000/01/rdf-schema#label> "A" .')
  await put(`${T}shared.txt`, 'for two', 'text/plain')
  await put(`${T}sub/b.txt`, 'b', 'text/plain')
  await put(`${T}sub/deep/c.txt`, 'c', 'text/plain')
  await put(`${T}.acl`, acl(T))
  await put(`${T}shared.txt.acl`, acl(`${T}shared.txt`, may))
  await put(`${T}sub/.acl`, acl(`${T}sub/`, may))
  for (const f of ['new', 'some', 'wrong', 'half', 'one', 'crew']) await put(`${R}${f}/keep.txt`, 'here before', 'text/plain')
  // Before SolidOS shows src/ for the first time: it does not look again.
  for (const f of ['many/f0.txt', 'crew/plain.txt']) await put(`${R}src/${f}`, 'soon', 'text/plain')
  await expectAccess(`${T}a.ttl`, '200 403 401')
  await expectAccess(`${T}shared.txt`, '200 200 401')
  await expectAccess(`${T}sub/deep/c.txt`, '200 200 401')
  return 'the second account reads shared.txt and sub/ only'
}

let trip = null
export async function realRoundTrip(POD) {
  const R = `${POD}archive-e2e/real/`, T = `${R}src/trip/`, N = `${R}new/trip/`
  trip = await archived(`${R}src/`, T)
  await dropShare(trip, R, `${R}new/`)
  const c = await settled()
  await shot('archive-real-back')
  check(c.dataset.state === 'done', words(c))
  for (const [f, want] of [['a.ttl', '200 403 401'], ['shared.txt', '200 200 401'], ['sub/b.txt', '200 200 401'], ['sub/deep/c.txt', '200 200 401']]) {
    await expectAccess(N + f, want)
    if (f !== 'a.ttl') check(await textOf(N + f) === await textOf(T + f), `${f} differs`)
  }
  check((await textOf(`${N}a.ttl`)).includes('"A"'), 'a.ttl differs')
  for (const f of ['.acl', 'shared.txt.acl', 'sub/.acl']) check(!(await textOf(N + f)).includes('/src/trip/'), `${f} is about the original`)
  return `${trip.documents} documents | ${words(c)}`
}

export async function realSomeThere(POD) {
  const R = `${POD}archive-e2e/real/`, S = `${R}some/trip/`
  await put(`${S}a.ttl`, '<#mine> <http://www.w3.org/2000/01/rdf-schema#label> "mine" .')
  await put(`${S}sub/b.txt`, 'mine', 'text/plain')
  await dropShare(trip, R, `${R}some/`)
  const c = await settled()
  await shot('archive-real-some')
  check((await textOf(`${S}a.ttl`)).includes('"mine"') && await textOf(`${S}sub/b.txt`) === 'mine', 'an existing file was changed')
  const now = {}
  for (const f of ['a.ttl', 'sub/b.txt', 'shared.txt', 'sub/deep/c.txt']) now[f] = await access(S + f)
  check(await textOf(`${S}shared.txt`) === 'for two' && await textOf(`${S}sub/deep/c.txt`) === 'c', 'a new file differs')
  check(now['a.ttl'] === '200 403 401' && now['sub/b.txt'] === '200 403 401', `others can read a file that was here: ${JSON.stringify(now)} | ${words(c)}`)
  return `${JSON.stringify(now)} | ${words(c)}`
}

export async function realOtherKeyIn(POD) {
  const R = `${POD}archive-e2e/real/`
  await fetch(`${A}/_key`, { method: 'POST', body: '{"right":false}' })
  try {
    await dropShare(trip, R, `${R}wrong/`)
    const c = await settled()
    check(c.dataset.state === 'failed' && words(c).includes('could not prove'), words(c))
    check((await pod(`${R}wrong/trip/`)).status === 404, 'something was written')
    return words(c)
  } finally {
    await fetch(`${A}/_key`, { method: 'POST', body: '{"right":true}' })
  }
}

const MANY = 400
const stopAt = async (n) => {
  const c = await until(() => cards().find((x) => x.dataset.state === 'running' && Number(/(\d+) of \d+/.exec(words(x))?.[1]) >= n), `${n} files`, 30000)
  await drag({ click: middle(button(c, 'Cancel')) })
}
export async function realCancel(POD) {
  const R = `${POD}archive-e2e/real/`, M = `${R}src/many/`
  await put(`${M}.acl`, acl(M))
  const files = Array.from({ length: MANY }, (_, i) => `f${i}.txt`)
  for (let i = 0; i < MANY; i += 20) await Promise.all(files.slice(i, i + 20).map((f) => put(M + f, f.repeat(400), 'text/plain')))
  const item = await toArchive(`${R}src/`, M)
  await stopAt(20)
  let c = await settled()
  check(c.dataset.state === 'failed' && words(c).includes('Cancelled'), `out: ${words(c)}`)
  const out = [words(c)]
  await until(async () => !(await item()), 'Pod Archive to drop the half item')
  const whole = await archived(`${R}src/`, M)
  await dropShare(whole, R, `${R}half/`)
  await answer('Copy') // asked for so many files
  await stopAt(20)
  c = await settled()
  await shot('archive-real-half')
  check(c.dataset.state === 'failed' && words(c).includes('Cancelled'), `back: ${words(c)}`)
  out.push(words(c))
  const there = []
  for (const f of files) if ((await pod(`${R}half/many/${f}`, { method: 'HEAD', cache: 'no-store' })).ok) there.push(f)
  check(there.length > 0 && there.length < MANY, `${there.length} of ${MANY} files after the stop`)
  for (const f of there.slice(0, 5)) { await expectAccess(`${R}half/many/${f}`, '200 403 401'); check(await textOf(`${R}half/many/${f}`) === f.repeat(400), `${f} is cut off`) }
  out.push(`${there.length} of ${MANY} there`)
  await dropShare(whole, R, `${R}half/`)
  c = await settled()
  check(c.dataset.state === 'done', `again: ${words(c)}`)
  const [, now, before] = /(\d+) files? copied.* (\d+) files? already/.exec(words(c)) ?? []
  check(Number(now) + Number(before) === MANY, `the numbers do not add up: ${words(c)}`)
  for (const f of [files[0], files[MANY - 1]]) check(await textOf(`${R}half/many/${f}`) === f.repeat(400), `${f} is missing after the second drop`)
  return [...out, words(c)].join(' | ')
}

/** Rules of one document that name a group and a person in files next to it, where the target has other files of those names. */
export async function realOneDocument(POD) {
  const R = `${POD}archive-e2e/real/`, O = `${R}src/one/`, T = `${R}one/`
  await put(`${O}people.ttl`, team('https://nobody.example/#me'))
  await put(`${O}card`, '<#ann> a <http://xmlns.com/foaf/0.1/Person> .')
  await put(`${O}note.txt`, 'a secret', 'text/plain')
  await put(`${O}note.txt.acl`, acl(`${O}note.txt`, `acl:agentGroup <${O}people.ttl#team>`, `acl:agent <${O}card#ann>`))
  await put(`${T}people.ttl`, team(other))
  await put(`${T}card`, `<#ann> <http://www.w3.org/2002/07/owl#sameAs> <${other}> .`)
  // Does this pod let the group in at all? Otherwise the result below would say nothing.
  await put(`${T}control.txt`, 'for the group', 'text/plain')
  await put(`${T}control.txt.acl`, acl(`${T}control.txt`, `acl:agentGroup <${T}people.ttl#team>`))
  await expectAccess(`${T}control.txt`, '200 200 401')
  await expectAccess(`${O}note.txt`, '200 403 401')
  const item = await archived(O, `${O}note.txt`)
  await dropShare(item, R, T)
  const c = await settled()
  await shot('archive-real-one')
  check(await textOf(`${T}note.txt`) === 'a secret', words(c))
  await expectAccess(`${T}note.txt`, '200 403 401')
  const a = await textOf(`${T}note.txt.acl`)
  for (const name of [`${O}people.ttl#team`, `${O}card#ann`]) check(a.includes(name), `not in the rules: ${name}\n${a}`)
  for (const name of [`${T}people.ttl`, `${T}card`, '<people.ttl', '<card']) check(!a.includes(name), `in the rules: ${name}\n${a}`)
  check((await textOf(`${T}people.ttl`)).includes(other), 'people.ttl was changed')
  return words(c)
}

export async function realGroupFolder(POD) {
  const R = `${POD}archive-e2e/real/`, G = `${R}src/crew/`, T = `${R}crew/crew/`
  await put(`${G}.acl`, acl(G))
  await put(`${G}people.ttl`, team('https://nobody.example/#me'))
  await put(`${G}plain.txt`, 'plain', 'text/plain')
  await put(`${G}secret.txt`, 'a secret', 'text/plain')
  await put(`${G}secret.txt.acl`, acl(`${G}secret.txt`, `acl:agentGroup <${G}people.ttl#team>`))
  await put(`${T}people.ttl`, team(other))
  await dropShare(await archived(`${R}src/`, G), R, `${R}crew/`)
  const c = await settled()
  await shot('archive-real-crew')
  check(c.dataset.state === 'failed' && /Not copied:.*secret\.txt/.test(words(c)), words(c))
  for (const f of ['secret.txt', 'secret.txt.acl']) check((await pod(T + f, { cache: 'no-store' })).status === 404, `${f} was written`)
  await expectAccess(`${T}plain.txt`, '200 403 401')
  check((await textOf(`${T}people.ttl`)).includes(other), 'people.ttl was changed')
  return words(c)
}

// ---- By hand (run-real.sh with HAND=1): a person drags, this recognises and checks it

const hand = (text) => fetch(`${A}/_hand`, text ? { method: 'POST', body: text } : {}).then((r) => r.json())

export async function handSetup(POD, webId) {
  other = webId
  const H = `${POD}hand/`, P = `${H}private/`, may = `acl:agent <${other}>`
  await put(`${P}a.ttl`, '<#a> <http://www.w3.org/2000/01/rdf-schema#label> "A" .')
  await put(`${P}shared.txt`, 'for two', 'text/plain')
  await put(`${P}sub/b.txt`, 'b', 'text/plain')
  await put(`${P}sub/deep/c.txt`, 'c', 'text/plain')
  await put(`${H}target/already here.txt`.replaceAll(' ', '%20'), 'here before', 'text/plain')
  await put(`${H}.acl`, acl(H))
  await put(`${P}.acl`, acl(P))
  await put(`${P}shared.txt.acl`, acl(`${P}shared.txt`, may))
  await put(`${P}sub/.acl`, acl(`${P}sub/`, may))
  await sameReaders(P)
  await open(H, P)
  return 'folders "private" and "target"'
}
async function sameReaders(at) {
  await expectAccess(`${at}a.ttl`, '200 403 401')
  for (const f of ['shared.txt', 'sub/b.txt', 'sub/deep/c.txt']) await expectAccess(at + f, '200 200 401')
}

/** Looks until `find` has an answer; a finished card that is not the wanted one is explained once. */
async function byHand(what, find, hint) {
  const { seconds } = await hand()
  const told = new Set()
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    // Somebody may log in there while this waits. Nothing counts from then on; the end of this run closes both apps.
    const { refusal } = await (await fetch(`${A}/_login`)).json()
    if (refusal) {
      await hand(`STOP  ${refusal} Please log out there.`)
      throw new Error(`STOP: ${refusal}`)
    }
    const v = await find()
    if (v) return v
    for (const c of cards().filter((x) => ['done', 'partial', 'failed'].includes(x.dataset.state) && !told.has(x))) {
      told.add(c)
      await sleep(600)
      if (await find()) break
      await hand(`   Not that yet. Data Kitchen says: ${words(c)}\n   ${hint}`)
    }
  }
  await hand(`FAIL  ${what}: this drag was missing. Nobody did it within ${seconds} seconds.`)
  throw new Error(`the drag was missing: ${what}`)
}
async function verdict(what, fn) {
  try {
    const good = await fn()
    await hand(`PASS  ${what}: ${good}`)
    return good
  } catch (e) {
    await hand(`FAIL  ${what}: ${e.message}`)
    throw e
  }
}
/** Without a person: the same drags from the simulator, to try this very mode. */
const rehearse = async (nth, fn) => { if ((await hand()).rehearse >= nth) { await sleep(1500); await fn() } }

export async function handOut(POD) {
  const H = `${POD}hand/`, P = `${H}private/`, what = 'Data Kitchen to Pod Archive'
  clear()
  await hand('READY')
  await hand('1 of 2  Drag the folder "private" from Data Kitchen (left) onto the left half of Pod Archive Test (right).\n        Please do not log in, in neither of the two windows.')
  let robot = null
  rehearse(1, async () => {
    // First the wrong folder, as a person might.
    for (const f of [`${H}target/`, P]) { await drag({ from: await open(H, f), end: 'copy' }); await until(() => real('accept_offer', { url: f }), 'the offer', 5000); await sleep(3000) }
  }).catch((e) => { robot = e })
  const item = await byHand(what, async () => { if (robot) throw robot; return (await real('items')).find((i) => i.root === P && i.state === 'ready') }, 'Please drag the folder "private".')
  return verdict(what, async () => {
    check(item.documents === 7, `${item.documents} documents instead of 7`)
    await until(() => !cards().some((c) => c.dataset.state === 'running'), 'the end of the copy')
    return '4 files and 3 access rules are in Pod Archive.'
  })
}

export async function handBack(POD) {
  const H = `${POD}hand/`, P = `${H}private/`, T = `${H}target/`, N = `${T}private/`, what = 'Pod Archive to Data Kitchen'
  clear()
  await open(H, T)
  await hand('2 of 2  Drag "private" from the list in Pod Archive Test (right) onto the folder "target" in Data Kitchen (left).\n        Data Kitchen then asks bottom left: click Copy.')
  let robot = null
  rehearse(2, async () => {
    const item = (await real('items')).find((i) => i.root === P)
    const url = await real('create_share', { item: item.id, path: '' })
    await drag({ url, to: await open(H, T) })
    await answer('Cancel') // as a person might
    await sleep(2500)
    await drag({ url, to: await open(H, T) })
    await answer('Copy')
  }).catch((e) => { robot = e })
  await byHand(what, async () => {
    if (robot) throw robot
    if (cards().some((c) => ['running', 'asking'].includes(c.dataset.state))) return false
    return (await pod(`${N}a.ttl`, { method: 'HEAD', cache: 'no-store' })).ok
  }, 'Please drag "private" from Pod Archive Test onto "target", and click Copy.')
  const good = await verdict(what, async () => {
    await sameReaders(N)
    check((await textOf(`${N}a.ttl`)).includes('"A"'), 'a.ttl differs')
    for (const f of ['shared.txt', 'sub/b.txt', 'sub/deep/c.txt']) check(await textOf(N + f) === await textOf(P + f), `${f} differs`)
    for (const f of ['.acl', 'shared.txt.acl', 'sub/.acl']) check(!(await textOf(N + f)).includes(P), `the rules in ${f} are about the original`)
    await sameReaders(P)
    return 'same files, same access rules. The second test account reads shared.txt and sub/ only, nobody else reads anything.'
  })
  await sleep(5000) // time to look
  return good
}
