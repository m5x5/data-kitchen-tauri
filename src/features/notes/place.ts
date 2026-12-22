/** Where a note belongs in Data Kitchen, and which builds take notes. No app imports: tests load this alone. */
import { cleanAddress, webAddress } from 'annotate-widget/private'
import { internalPage, isInternal } from '../../core/uri'
import { parseWebUri } from '../web/model'

/**
 * The address stored with a note for a tab's address: `kitchen:<page>` without its query (it can hold other
 * addresses), or the resource's address without credentials, query and login fragments. null: no notes here, for
 * web pages (a native view above this page) and anything unknown.
 */
export function noteAddress(uri: string | null | undefined): string | null {
  if (!uri || isWebTab(uri)) return null
  if (isInternal(uri)) {
    const page = internalPage(uri)
    return page ? `kitchen:${page}` : null
  }
  return cleanAddress(uri) || null
}

export const isWebTab = (uri: string | null | undefined) => !!uri && (parseWebUri(uri) !== null || internalPage(uri) === 'web')

export { webAddress }

/** Addresses of notes come from the pod: only what noteAddress itself could have made is opened. */
export const opens = (address: string) => noteAddress(address) === address

const ORIGINS = ['http://localhost:47391', 'http://localhost:47390']
/** The real app only; tests have a window of their own and never write to the pod. */
export const takesNotes = (env: { tauri: boolean; e2e: boolean; origin: string }) => env.tauri && !env.e2e && ORIGINS.includes(env.origin)

/** The stand-in a test names. The real bridge's port is refused. */
export function standIn(address: string): string {
  if (new URL(address).port === '4790') throw new Error('Tests never use the real bridge.')
  return address
}
