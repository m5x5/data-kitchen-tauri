// Test data, used by the stand-in and inside the app window.
export const SHARE = 'a'.repeat(32)

/** A share from {path: body}: Turtle for folders and *.ttl/*.acl, text for the rest. "{root}" is the share's address. */
export function shareOf(root, files) {
  const at = new URL(root).pathname
  const folders = { '': new Set() }
  for (const path of Object.keys(files)) {
    const parts = path.split('/')
    let dir = ''
    for (const p of parts.slice(0, -1)) {
      (folders[dir] ??= new Set()).add(`${dir}${p}/`)
      dir += `${p}/`
      folders[dir] ??= new Set()
    }
    if (parts.at(-1) && !path.endsWith('.acl')) folders[dir].add(path)
  }
  const out = {}
  for (const [dir, members] of Object.entries(folders)) {
    out[at + dir] = ['text/turtle', `<${root}${dir}> a <http://www.w3.org/ns/ldp#Container> .\n` + [...members].map((m) => `<${root}${dir}> <http://www.w3.org/ns/ldp#contains> <${root}${m}> .`).join('\n')]
  }
  for (const [path, body] of Object.entries(files)) {
    if (path.endsWith('/')) continue
    out[at + path] = [/\.(ttl|acl)$|\/card$/.test(path) ? 'text/turtle' : 'text/plain', body.replaceAll('{root}', root)]
  }
  return out
}
