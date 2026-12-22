import type { ComponentType } from 'preact'
import type { LucideIcon } from 'lucide-preact'
import type { Tab } from '../tabs'
import type { FetchRoute } from '../core/fetchRouter'

/** Props of a feature page: the tab it is shown in. */
export interface PageProps {
  tab: Tab
}

/**
 * A feature: one folder under src/features/<id>/ whose index.tsx default-exports this object.
 * The registry finds it automatically (import.meta.glob); no shared file needs editing.
 */
export interface Feature {
  /** Lowercase id, [a-z0-9-]. Also the internal page address: kitchen:<id>. */
  id: string
  title: string
  /** lucide-preact icon component, shown in lists and the tab. */
  icon?: LucideIcon
  /** A page shown in a tab at kitchen:<id>. */
  page?: ComponentType<PageProps>
  /** An entry in the native Tools menu (accelerator like "CmdOrCtrl+Shift+J"). Default action: open the page. */
  menu?: { label?: string; accelerator?: string; run?: () => void }
  /** Lower sorts first in the Tools menu and on the start page. Default 100. */
  order?: number
  /** Built-in pages are reached through their own menus/buttons and stay out of the Tools menu. */
  builtin?: boolean
  /**
   * Fetch routes for the SolidOS store (checked before the normal session fetch). Each declares
   * the URL scopes it serves; the embedded pod's and login providers' origins are refused.
   * Registered with the id "<feature id>:<route id>".
   */
  fetchRoutes?: FetchRoute[]
  /** A section on the Settings page (use <Section> from the kit). */
  settings?: ComponentType
  /** Called once at start-up after the chrome is rendered (subscribe to events, etc.). */
  init?: () => void | Promise<void>
}

export function defineFeature(f: Feature): Feature {
  return f
}
