/// <reference types="vite/client" />
declare global {
  interface Window {
    panes: any
    UI: any
    $rdf: any
    SolidLogic: any
    __TAURI_INTERNALS__?: unknown
    __dkE2eLoginError?: string
    dk?: any
  }
}
export {}
