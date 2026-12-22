/**
 * Addresses from pod documents end up in frames and links. Only addresses that load something belong
 * there; script addresses are replaced or not followed.
 */
export function isScriptAddress(value: unknown): boolean {
  // Parsed as the browser does it: it ignores tabs, line breaks and leading spaces.
  try { return new URL(String(value), 'http://localhost/').protocol === 'javascript:' } catch { return false }
}

export function refuseScriptAddresses(win: Window & typeof globalThis = window): void {
  const safe = (v: unknown) => (isScriptAddress(v) ? 'about:blank' : String(v))
  for (const [ctor, name] of [[win.HTMLIFrameElement, 'src'], [win.HTMLEmbedElement, 'src'], [win.HTMLObjectElement, 'data']] as const) {
    const proto = ctor.prototype as HTMLElement
    const set = proto.setAttribute
    Object.defineProperty(proto, 'setAttribute', { configurable: true, writable: true, value(this: HTMLElement, k: string, v: string) { set.call(this, k, String(k).toLowerCase() === name ? safe(v) : v) } })
    const prop = Object.getOwnPropertyDescriptor(proto, name)
    if (prop?.set) Object.defineProperty(proto, name, { ...prop, set(this: HTMLElement, v: string) { prop.set!.call(this, safe(v)) } })
  }
  for (const type of ['click', 'auxclick']) {
    win.document.addEventListener(type, (e) => {
      for (const n of e.composedPath()) {
        const href = (n as Element).getAttribute?.('href') ?? (n as Element).getAttribute?.('xlink:href')
        if (href && isScriptAddress(href)) e.preventDefault()
      }
    }, true)
  }
}
