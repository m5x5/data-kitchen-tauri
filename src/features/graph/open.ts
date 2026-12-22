import { tabs } from '../../tabs'

export const graphUri = (source = '') => 'kitchen:graph' + (source ? '?source=' + encodeURIComponent(source) : '')
export function parseGraphUri(uri: string): string {
  return new URLSearchParams(uri.split('?').slice(1).join('?')).get('source') ?? ''
}
/** Show a document as a graph, a formatted text or a diagram, next to its source. */
export function openGraph(source: string): void {
  tabs.open(graphUri(source))
}
