/**
 * The copy/move/delete engine works on "spaces": a pod seen through one login (pod.ts) or a local
 * folder the user picked (local.ts). plan.ts looks at both sides without changing anything,
 * run.ts carries a plan out.
 */
export interface Entry {
  url: string
  container: boolean
  size?: number
  modified?: string
}

export interface Listing {
  entries: Entry[]
  storageRoot: boolean
  aclUrl?: string
  metaUrl?: string
  /** Members the server listed that are not direct children of the folder. Never touched. */
  foreign: string[]
}

export interface Stat {
  url: string
  container: boolean
  type?: string
  etag?: string
  size?: number
  storageRoot: boolean
  aclUrl?: string
  metaUrl?: string
  /** WAC-Allow says that anyone can read it. */
  publicRead?: boolean
  /** Owners the server names for a pod root (solid:owner). */
  owners?: string[]
}

export interface FileBody extends Stat {
  bytes: Uint8Array
}

export interface WriteOptions {
  type: string
  /** Only create: fail when something is there. */
  create?: boolean
  /** Only replace this version. */
  etag?: string
}

export interface Space {
  kind: 'pod' | 'local'
  /** null = nothing there. */
  stat(url: string): Promise<Stat | null>
  /** null = no such folder. */
  list(url: string): Promise<Listing | null>
  read(url: string): Promise<FileBody>
  write(url: string, bytes: Uint8Array, opts: WriteOptions): Promise<void>
  mkdir(url: string): Promise<void>
  /** Deletes one resource. "Already gone" counts as success. */
  remove(url: string, etag?: string): Promise<void>
}

export type Action = 'copy' | 'move' | 'delete'

/**
 * keep-source: the source wins, files only in the target stay.
 * keep-target: existing files stay, only missing ones are added.
 * replace:     the target folder becomes the same as the source; files only in the target are deleted.
 */
export type ConflictMode = 'keep-source' | 'keep-target' | 'replace'

export interface Job {
  source: string
  target?: string
}

export interface PlanItem {
  source: string
  target: string
  container: boolean
  /** Something is at the target already. */
  exists: boolean
  do: 'write' | 'skip' | 'blocked'
  reason?: string
  targetEtag?: string
  aclUrl?: string
  metaUrl?: string
  size?: number
}

export interface Failure {
  url: string
  step: 'list' | 'read' | 'write' | 'create folder' | 'permissions' | 'metadata' | 'verify' | 'delete'
  message: string
}

export interface Plan {
  action: Action
  jobs: Job[]
  conflict: ConflictMode
  withAcl: boolean
  source: Space
  target: Space
  /** Copy/move: folders before their contents. */
  items: PlanItem[]
  /** Delete: what will be removed. Replace: what exists only in the target and will be removed. */
  removals: Entry[]
  files: number
  folders: number
  bytes: number | null
  /** Files that exist on both sides. */
  conflicts: PlanItem[]
  /** Parts that could not be looked at. They end up in the result's failure list. */
  scanFailures: Failure[]
  /** Reasons why this must not run at all. */
  problems: string[]
  warnings: string[]
}

export interface Progress {
  phase: 'copy' | 'permissions' | 'delete' | 'done'
  done: number
  total: number
  bytes: number
  current: string
}

export interface Result {
  action: Action
  ok: boolean
  cancelled: boolean
  copied: number
  foldersCreated: number
  verified: number
  skipped: number
  deleted: number
  permissions: number
  failures: Failure[]
  /** Items of a move that are still at the source, and why. */
  kept: { url: string; reason: string }[]
  notes: string[]
}

export class SpaceError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled')
  }
}
