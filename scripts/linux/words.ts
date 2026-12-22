/**
 * The interface is written for the Mac. In a Linux build (vite.config.ts) the source passes through here:
 * names of Mac programs, key signs and the ⌘ key become the ones of a Linux desktop. The Mac build is not touched.
 */
const KEY: Record<string, string> = { '⌘': 'Ctrl+', '⌥': 'Alt+', '⇧': 'Shift+' }
const keys = (signs: string) => ['⌘', '⌥', '⇧'].filter((k) => signs.includes(k)).map((k) => KEY[k]).join('')

/** Whole sentences first: they are about something Linux does not have. Every one must still exist (tests/linux-words.test.ts). */
export const SENTENCES: [string, string][] = [
  ['macOS may be asking for access to your keychain: look for its dialog and allow Data Kitchen to use the “WebCrypto Master Key”.', 'The provider may be slow or not reachable.'],
  ['it is kept in your macOS Keychain until', 'it is kept in the keyring of your desktop until'],
  ['are app logins in your macOS Keychain, not passwords.', 'are app logins in the keyring of your desktop (Secret Service), not passwords. A login on a provider’s own page is not stored on Linux: it ends when you quit.'],
  ['The session is kept across restarts until you log out.', 'On Linux this login ends when you quit; “Remember…” under Accounts keeps one in the keyring of your desktop, if your provider supports it.'],
  ['deleted from your Keychain.', 'deleted from your keyring.'],
  ['pl-19.5', 'pl-2'], // room for the window buttons of macOS
  ["['⌥⌘← / ⌥⌘→', 'Previous / next tab']", "['Ctrl+PageUp / Ctrl+PageDown', 'Previous / next tab']"],
]

export function linuxWords(code: string): string {
  for (const [mac, linux] of SENTENCES) code = code.replaceAll(mac, linux)
  return code
    .replace(/<p>After an update, macOS may ask whether[^\n]*?<\/p>/g, '')
    .replace(/\.metaKey\b/g, '.ctrlKey')
    .replace(/[⌘⌥⇧]+(-click)?/g, (m) => (m.endsWith('-click') ? 'Ctrl-click' : keys(m)))
    .replace(/(Ctrl\+(?:Alt\+|Shift\+)*)↩/g, '$1Enter')
    .replace(/\b(a) Mac app\b/g, '$1n app').replace(/\bMac app(s?)\b/g, 'app$1')
    .replace(/\b([Tt]his|[Tt]he) Mac\b/g, '$1 computer').replace(/'mac', label: 'this Mac'/g, "'mac', label: 'this computer'")
    .replace(/\b[Ii]n the Finder\b/g, 'in the file manager').replace(/\b(in|from|with) Finder\b/g, '$1 the file manager')
    .replace(/\bmacOS Keychain\b/g, 'keyring').replace(/\bKeychain\b/g, 'Keyring')
}
