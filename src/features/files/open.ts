/**
 * For other features (context menu, pod browser): open the file manager with a filled-in form.
 * Nothing happens until the user has looked at the plan and starts it.
 *
 *   openFileManager({ source: uri })                       save something to a pod
 *   openFileManager({ source: uri, to: 'mac' })            save it to this Mac
 *   openFileManager({ target: folder, from: 'mac' })       load files into a folder
 *   openFileManager({ source: uri, action: 'delete' })
 */
import { tabs } from '../../tabs'
import type { Action } from './engine/types'

export interface FileManagerPrefill {
  source?: string
  target?: string
  action?: Action
  /** Where the source is; default "pod" (any web address). */
  from?: 'pod' | 'mac'
  to?: 'pod' | 'mac'
  /** WebID to use; default: the login that belongs to the address. */
  sourceLogin?: string
  targetLogin?: string
}

export function fileManagerUri(p: FileManagerPrefill): string {
  const q = new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => !!e[1]))
  return 'kitchen:files' + (q.size ? '?' + q : '')
}

export function readPrefill(uri: string | null | undefined): FileManagerPrefill {
  const q = new URLSearchParams(uri?.split('?').slice(1).join('?') ?? '')
  const pick = <T extends string>(k: string, allowed: T[]) => allowed.find((a) => a === q.get(k))
  return {
    source: q.get('source') ?? undefined,
    target: q.get('target') ?? undefined,
    action: pick('action', ['copy', 'move', 'delete']),
    from: pick('from', ['pod', 'mac']),
    to: pick('to', ['pod', 'mac']),
    sourceLogin: q.get('sourceLogin') ?? undefined,
    targetLogin: q.get('targetLogin') ?? undefined,
  }
}

export function openFileManager(p: FileManagerPrefill = {}, opts: { background?: boolean } = {}): void {
  tabs.open(fileManagerUri(p), opts)
}
