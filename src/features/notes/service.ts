/**
 * Notes on this window with the annotation tool (../annotate-widget, "annotate-widget/embed"). They go to the pod
 * inbox bridge on this Mac, which stores them on the user's pod. The tool shows only while the bridge answers.
 */
import type { Embedded } from 'annotate-widget/embed'
import { deleteUnsent, sendUnsent, unsentNotes } from 'annotate-widget/unsent'
import { noteAddress, opens } from './place'

const PROJECT = 'data-kitchen'
const SWITCH = 'dk-ui:notes'

export interface NotesHost {
  /** The tab's address, id, title and part of the page. */
  tab: () => { id: string; uri: string | null; title: string; view: Element } | undefined
  onTabs: (listener: () => void) => () => void
  /** Show an address: the tab that has it, or a new one. */
  open: (address: string) => void
  /** Open a note's document on the pod, after showing the host. */
  openLink: (url: string) => void
}

export class Notes {
  /** Notes are possible in this build. */
  possible = false
  /** Switched on, and the bridge answers. */
  available = false
  private endpoint?: string
  private tool?: Embedded
  private loading?: Promise<void>
  private subs = new Set<() => void>()

  constructor(private host: NotesHost) {}

  subscribe(fn: () => void) {
    this.subs.add(fn)
    return () => void this.subs.delete(fn)
  }
  private tell = () => {
    this.available = this.tool?.state().available ?? false
    this.subs.forEach((f) => f())
  }
  /** Notes kept in this app because they are not sent yet, also while the tool is off. */
  get unsent() {
    return unsentNotes(PROJECT)
  }
  deleteUnsent(which: 'all' | 'old') {
    deleteUnsent(PROJECT, which)
  }
  /** False when the bridge does not answer. */
  async sendUnsent(): Promise<boolean> {
    if (!this.on) await this.turn(true)
    if (!(await this.check())) return false
    sendUnsent(PROJECT)
    return true
  }
  /** Something is being written that is lost when the tool goes away. */
  get unsaved() {
    return this.tool?.unsaved() ?? false
  }

  get on() {
    return localStorage.getItem(SWITCH) !== 'off'
  }
  async turn(on: boolean) {
    if (on) localStorage.removeItem(SWITCH)
    else localStorage.setItem(SWITCH, 'off')
    await this.apply()
  }
  async start(endpoint?: string) {
    this.possible = true
    this.endpoint = endpoint
    await this.apply()
  }
  toggle() {
    this.tool?.toggle()
  }
  check() {
    return this.tool?.check() ?? Promise.resolve(false)
  }

  private async apply() {
    if (this.possible && this.on) {
      await (this.loading ??= this.load().finally(() => (this.loading = undefined)))
      if (!this.on) this.stop() // switched off while it was loading
    } else this.stop()
    this.tell()
  }
  private stop() {
    this.tool?.stop()
    this.tool = undefined
  }
  private async load() {
    if (this.tool) return
    const { embedAnnotations } = await import('annotate-widget/embed')
    if (!this.on) return
    this.tool = embedAnnotations({
      project: PROJECT,
      endpoint: this.endpoint,
      shortcut: false, // the Tools menu has it
      place: () => {
        const tab = this.host.tab()
        return { address: noteAddress(tab?.uri), key: `${tab?.id} ${tab?.uri}`, title: tab?.title }
      },
      // Tabs in the background stay in the document; their text belongs to no note here.
      within: () => this.host.tab()?.view ?? null,
      onPlaceChange: this.host.onTabs,
      open: (address) => { if (opens(address)) this.host.open(address) },
      openLink: this.host.openLink,
    })
    this.tool.subscribe(this.tell)
  }
}
