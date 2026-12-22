/** Is the program on the port Pod Archive? Answered by the native side, which holds the shared key. */
import { invoke } from '@tauri-apps/api/core'
import type { Prover } from 'zeroth-pod/src/handoff.ts'
import { inTauri } from '../../backend'
import { ARCHIVE, NOWHERE } from './guard'

/** The native side says where Pod Archive is; only a test build ever names another port. */
export async function archiveAddress(): Promise<string> {
  if (!inTauri) return ARCHIVE
  const port = await invoke<number | null>('archive_port').catch(() => null)
  return port ? `http://127.0.0.1:${port}` : NOWHERE
}

/**
 * `undefined`: Pod Archive has left no key on this Mac, so it cannot prove itself and the person is
 * asked instead. With a key there is no way around the proof, also not when the key cannot be used:
 * then every nonce fails with the reason.
 */
export async function archiveProver(): Promise<Prover | undefined> {
  if (!inTauri) return undefined
  const next = async () => {
    const n = await invoke<string | null>('archive_nonce').catch((e) => { throw new Error(String(e)) })
    if (!n) throw new Error('The key of Pod Archive is gone.')
    return n
  }
  let first: string | null
  try {
    first = await invoke<string | null>('archive_nonce')
  } catch (e) {
    return { nonce: async () => { throw new Error(String(e)) }, prove: async () => false }
  }
  if (!first) return undefined
  return {
    nonce: async () => { const n = first; first = null; return n ?? next() },
    prove: (fields, proof) => invoke<boolean>('archive_prove', { fields, proof }),
  }
}
