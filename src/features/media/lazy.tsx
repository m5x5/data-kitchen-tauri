import type { ComponentType } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { PageProps } from '../types'
import { Button, ErrorText, Page, Spinner } from '../../ui/kit'

/**
 * A page whose code (and the data it bundles) is loaded when it is first shown. The registry
 * imports every feature's index.tsx at start-up, so these stay tiny.
 */
export function lazyPage(load: () => Promise<{ default: ComponentType<PageProps> }>): ComponentType<PageProps> {
  let Loaded: ComponentType<PageProps> | null = null
  return function LazyPage(props: PageProps) {
    const [, force] = useState(0)
    const [error, setError] = useState<string | null>(null)
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (Loaded) return
      let live = true
      setError(null)
      load().then((m) => { Loaded = m.default; if (live) force((n) => n + 1) }, (e) => { if (live) setError(String((e as Error)?.message ?? e)) })
      return () => { live = false }
    }, [attempt])
    if (Loaded) return <Loaded {...props} />
    return (
      <Page>
        {error
          ? <><ErrorText>This page could not be loaded: {error}</ErrorText><Button class="mt-3" onClick={() => setAttempt((n) => n + 1)}>Try again</Button></>
          : <p class="flex items-center gap-2 text-muted" aria-live="polite" data-busy><Spinner />Loading…</p>}
      </Page>
    )
  }
}
