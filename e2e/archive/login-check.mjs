// Is Pod Archive Test logged in to a pod? All its test runs share one web storage, whatever the test folder.
//   node login-check.mjs <web storage folder>…      silent and 0: no login; otherwise the reason and 1
// Read only. Of the values only "login" is read, the address of the login server (pod-archive/src/auth.ts);
// of everything else only the names, because tokens may be in there. What cannot be read counts as a login.
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
export const STORAGE = join(homedir(), 'Library/WebKit/dev.mpeters.pod-archive-test')

/** The login servers that are remembered in one web storage folder. Throws when that is not certain. */
export function logins(folder, started = false) {
  if (!existsSync(folder)) {
    if (started) throw new Error('its web storage is not where it should be')
    return [] // never used
  }
  const stored = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory() && /(^|\/)LocalStorage(\/|$)/i.test(f.parentPath.slice(folder.length)))
  const found = new Set()
  for (const f of stored) {
    if (/^localstorage\.sqlite3-(wal|shm)$/.test(f.name) && stored.some((o) => o.parentPath === f.parentPath && o.name === 'localstorage.sqlite3')) continue
    if (f.name !== 'localstorage.sqlite3' || !f.isFile()) throw new Error('its web storage has a form that is not known here')
    const db = new DatabaseSync(join(f.parentPath, f.name), { readOnly: true, timeout: 2000 })
    try {
      const names = db.prepare('SELECT key FROM ItemTable').all().map((r) => String(r.key))
      if (names.includes('login')) {
        const { value } = db.prepare("SELECT value FROM ItemTable WHERE key = 'login'").get()
        const text = typeof value === 'string' ? value : new TextDecoder('utf-16le').decode(value)
        found.add(URL.canParse(text) && new URL(text).origin !== 'null' ? new URL(text).origin : 'a server whose address cannot be read')
      } else if (names.some((n) => n.startsWith('solidClientAuthenticationUser:'))) found.add('a server that is not named')
    } finally {
      db.close()
    }
  }
  return [...found]
}

/** Why nothing may be dragged now, or null. `allowed`: the login server of this very run. */
export function refusal(folders, { started = false, allowed = null } = {}) {
  try {
    if (!folders.length) throw new Error('no web storage was named')
    const others = [...new Set(folders.flatMap((f) => logins(f, started)))].filter((o) => !allowed || o !== new URL(allowed).origin)
    return others.length ? `Pod Archive Test is logged in to ${others.join(' and ')}. That is not the test pod.` : null
  } catch (e) {
    return `It is not certain that Pod Archive Test is logged out: ${e.message}.`
  }
}

if (process.argv[1] === import.meta.filename) {
  const no = refusal(process.argv.slice(2))
  if (no) { console.log(no); process.exitCode = 1 }
}
