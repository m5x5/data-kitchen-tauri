/** Connects copying and syncing to the app: logins, the embedded pod, timers. */
import { store } from '../../store'
import { accounts } from '../accounts/accounts'
import { mayServe } from '../accounts/routing'
import { forget, label } from '../files/format'
import { knownPods, shortId, webIdFor, type KnownPod } from '../files/sessions'
import { BrowserDb } from './db'
import { strict, type Login } from './login'
import { browserLock, Pairs, type LoginFor, type PairSide } from './pairs'

const loginAs = (webId: string): Login =>
  strict(webId, accounts.fetchFor(webId), (url) => { const a = accounts.get(webId); return !!a && mayServe(url, a, store.config.podLocations) })

/** The login that answers `url` now. It stays the same for the whole copy. */
export function loginAt(url: string): Login | null {
  const webId = webIdFor('auto', url)
  return webId ? loginAs(webId) : null
}

/** Pods that somebody is logged in to. */
export const ownPods = (): KnownPod[] => knownPods().filter((p) => webIdFor('auto', p.url))

const localPath = (url: string): string | undefined => { const base = store.pod?.podUrl; return base && url.startsWith(base) ? url.slice(base.length) : undefined }

export function sideAt(url: string): PairSide | null {
  const webId = webIdFor('auto', url)
  const local = localPath(url)
  return webId ? { url, webId, ...(local === undefined ? {} : { local }) } : null
}

const loginFor: LoginFor = (side) => {
  if (side.local !== undefined) {
    if (store.pod?.state !== 'running' || !store.pod.podUrl) return { wait: 'The local pod is not running.' }
    if (store.pod.podUrl + side.local !== side.url) return { moved: true }
  }
  const a = accounts.get(side.webId)
  if (a && mayServe(side.url, a, store.config.podLocations)) return loginAs(side.webId)
  if (a?.status === 'connecting') return { wait: `Logging in as ${shortId(side.webId)}` }
  return { wait: a?.status === 'ready' ? `${shortId(side.webId)} is no longer the login for this pod.` : `Waiting for the login as ${shortId(side.webId)}.` }
}

export const pairs = new Pairs({ db: new BrowserDb(), loginFor, lock: browserLock, now: () => Date.now() })

/** What a side is called in short. */
export function sideName(url: string, otherUrl: string): string {
  if (localPath(url) !== undefined && localPath(otherUrl) === undefined) return 'the local pod'
  const host = new URL(url).host
  return host === new URL(otherUrl).host ? label(url) : host
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/
/** The Mac is offline and this address is not on it. */
export const offline = (...urls: string[]) => !navigator.onLine && urls.some((u) => { try { return !LOOPBACK.test(new URL(u).hostname) } catch { return false } })

export function startSyncing(): void {
  const tick = () => void pairs.tick().catch((e) => console.error('sync', e))
  let soon: ReturnType<typeof setTimeout> | undefined
  /** Something that a pair may have waited for has changed. */
  const again = () => { clearTimeout(soon); soon = setTimeout(() => { void pairs.checks.sweep(loginAs).catch((e) => console.error('check files', e)); tick() }, 1500) }
  const told = new Map<string, string>()
  const ran = new Map<string, number>()
  pairs.subscribe(() => {
    for (const p of pairs.list) {
      if (pairs.running.has(p.id)) continue
      const name = label(p.a.url)
      const news = p.review ? `${name} is not synced any more until you look at it: ${p.review}` : p.failures >= 3 ? `${name} could not be synced ${p.failures} times.` : ''
      const kind = p.review ? 'review' : p.failures >= 3 ? 'failing' : ''
      if (news && told.get(p.id) !== kind) store.toast('error', news, 10_000)
      told.set(p.id, kind)
      if (p.last && ran.get(p.id) !== p.last.at) {
        ran.set(p.id, p.last.at)
        forget(p.last.items.flatMap((i) => [p.a.url + i.path, p.b.url + i.path]))
      }
    }
  })
  accounts.subscribe(again)
  window.addEventListener('online', again)
  window.addEventListener('online', () => void pairs.retry().catch((e) => console.error('sync', e)))
  setInterval(tick, 15_000)
  again()
}
