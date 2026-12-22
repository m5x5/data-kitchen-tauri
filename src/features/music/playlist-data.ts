// The playlists and the releases they point into, as one chunk loaded when Playlists is opened.
export const playlists = strip(import.meta.glob<string>('./data/playlists/*.ttl', { eager: true, query: '?raw', import: 'default' }))
export const releases = strip(import.meta.glob<string>('./data/releases/*.ttl', { eager: true, query: '?raw', import: 'default' }))

function strip(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k.replace('./data/', ''), v]))
}
