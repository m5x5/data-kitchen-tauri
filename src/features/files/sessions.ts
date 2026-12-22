/**
 * Which login a request uses. "auto" lets the app decide by address (the routed fetch, including
 * the fallback for public pages without CORS); a WebID means exactly that login (accounts feature).
 */
import { invoke } from '@tauri-apps/api/core'
import { mash, routedFetch } from '../../solid'
import { store } from '../../store'
import { accounts } from '../accounts/accounts'
import { localSpace, LOCAL } from './engine/local'
import { podSpace, type Fetch } from './engine/pod'
import type { Space } from './engine/types'
import { isInside } from './engine/url'

export type Session = 'auto' | string

export interface SessionInfo {
  id: Session
  label: string
}

export function shortId(webId: string): string {
  try {
    const u = new URL(webId)
    const seg = u.pathname.split('/').filter((s) => s && s !== 'profile' && s !== 'card')
    return seg.length ? `${decodeURIComponent(seg[0])} (${u.host})` : u.host
  } catch { return webId }
}

export function sessions(): SessionInfo[] {
  return accounts.list().filter((a) => a.status === 'ready').map((a) => ({ id: a.webId, label: shortId(a.webId) }))
}

/** The local pod answers to its owner, also while another account is the active one. */
function ownerFor(url: string): string | null {
  const { podUrl, ownerWebId } = store.pod ?? {}
  if (!podUrl || !ownerWebId || !isInside(url, podUrl) || accounts.explicit(url)) return null
  return accounts.get(ownerWebId)?.status === 'ready' ? ownerWebId : null
}

export function fetchFor(session: Session): Fetch {
  if (session !== 'auto') return (u, i) => accounts.fetchFor(session)(u, i)
  return (u, i) => { const owner = ownerFor(u); return owner ? accounts.fetchFor(owner)(u, i) : routedFetch()(u, i) }
}

/** The WebID that will act on `url`, or null when nobody is logged in there. */
export function webIdFor(session: Session, url: string): string | null {
  if (session !== 'auto') return session
  return ownerFor(url) ?? accounts.accountFor(url)?.webId ?? null
}

export function spaceFor(url: string, session: Session): Space {
  return url.startsWith(LOCAL) ? localSpace(invoke) : podSpace(fetchFor(session), mash.$rdf)
}

export const podSpaceFor = (session: Session) => podSpace(fetchFor(session), mash.$rdf)

export interface KnownPod {
  url: string
  label: string
}

/** Pods the app knows of: the embedded one, the user's list and those of the logged-in people. */
export function knownPods(): KnownPod[] {
  const out: KnownPod[] = []
  const add = (url: string | null | undefined, label?: string) => {
    if (!url || !/^https?:/.test(url)) return
    let u: URL
    try { u = new URL(url) } catch { return }
    const href = u.href.endsWith('/') ? u.href : u.href + '/'
    if (!out.some((p) => p.url === href)) out.push({ url: href, label: label || u.host + u.pathname.replace(/\/$/, '') })
  }
  add(store.pod?.state === 'running' ? store.pod.podUrl : null, 'Local pod')
  for (const l of store.config.podLocations ?? []) add(l.uri, l.name)
  for (const a of accounts.list()) a.pods.forEach((p) => { if (p !== store.pod?.baseUrl + '/') add(p) })
  add(store.config.remoteBase)
  return out
}

export function protectedRoots(): string[] {
  return knownPods().map((p) => p.url)
}
