import { tabs } from '../tabs'

/** Click handler: open in this tab, or in a background tab with ⌘. */
export const go = (uri: string) => (e: MouseEvent) => (e.metaKey ? tabs.open(uri, { background: true }) : tabs.go(uri))

export function ago(ms: number): string {
  const d = (Date.now() - ms) / 1000
  if (d < 60) return 'just now'
  if (d < 3600) return `${Math.round(d / 60)} min ago`
  if (d < 86400) return `${Math.round(d / 3600)} h ago`
  return new Date(ms).toLocaleDateString()
}
