/** Look at one file with the login of its pane. Content is only shown, never run. */
import { useEffect, useState } from 'preact/hooks'
import { ExternalLink, Eye } from 'lucide-preact'
import { Button, Dialog, ErrorText, Muted, Pre, Spinner } from '../../ui/kit'
import { tabs } from '../../tabs'
import type { FileBody } from '../files/engine/types'
import { nameOf } from '../files/engine/url'
import { bytesText, label } from '../files/format'
import { podSpaceFor, type Session } from '../files/sessions'

const TEXT = /^(text\/|application\/(json|ld\+json|xml|rdf\+xml|n-triples|n-quads|trig|javascript|sparql|yaml|x-ndjson|.*\+(json|xml)))/
const MAX_TEXT = 200_000

export function View({ url, session, onClose }: { url: string; session: Session; onClose: () => void }) {
  const [file, setFile] = useState<FileBody | null>(null)
  const [blob, setBlob] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let on = true
    let made: string | null = null
    podSpaceFor(session).read(url).then((f) => {
      if (!on) return
      if (/^(image|audio|video)\//.test(f.type ?? '')) setBlob((made = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.type }))))
      setFile(f)
    }, (e) => { if (on) setError((e as Error).message) })
    return () => { on = false; if (made) URL.revokeObjectURL(made) }
  }, [url])
  const type = (file?.type ?? '').split(';')[0]
  const text = file && TEXT.test(type) ? new TextDecoder().decode(file.bytes.subarray(0, MAX_TEXT)) : null
  return (
    <Dialog id="dk-pod-view" class="w-200" title={nameOf(url)} icon={<Eye size={18} class="text-accent" />} onClose={onClose}>
      <Muted class="mb-2 text-sm [overflow-wrap:anywhere]">{label(url)}{file ? ` · ${type || 'unknown type'} · ${bytesText(file.bytes.length)}` : ''}</Muted>
      {error ? <ErrorText>{error}</ErrorText>
        : !file ? <p class="flex items-center gap-2 text-muted" aria-live="polite"><Spinner />Loading…</p>
        : blob && type.startsWith('image/') ? <img src={blob} alt={nameOf(url)} class="mx-auto max-h-[55vh] max-w-full object-contain" />
        : blob && type.startsWith('audio/') ? <audio src={blob} controls class="w-full" />
        : blob ? <video src={blob} controls class="max-h-[55vh] w-full" />
        : text != null ? <><div class="[&_pre]:max-h-[55vh]"><Pre>{text || '(empty)'}</Pre></div>{file.bytes.length > MAX_TEXT && <Muted class="mt-1 text-sm">Only the beginning is shown.</Muted>}</>
        : <Muted>This type cannot be shown here. Save it to this Mac or open it in a tab.</Muted>}
      <div class="mt-4 flex justify-end gap-2">
        <Button onClick={() => { onClose(); tabs.open(url) }}><ExternalLink size={14} />Open in a tab</Button>
        <Button variant="primary" onClick={onClose}>Close</Button>
      </div>
    </Dialog>
  )
}
