import { tabs } from '../../tabs'
import { webUri } from './model'

/** Open an ordinary web page in a new tab (native view without access to the app). */
export function openWebPage(url: string, { background = false } = {}): void {
  tabs.open(webUri(url), { background })
}
