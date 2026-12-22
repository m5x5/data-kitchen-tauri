/** Text size: page zoom of the whole window, saved in the settings. Light/dark is set in Settings → General. */
import { ALargeSmall } from 'lucide-preact'
import { backend, inTauri } from '../../backend'
import { useStore, store } from '../../store'
import { Field, Muted, Section, Segmented } from '../../ui/kit'
import { defineFeature } from '../types'
import { TEXT_SIZES, sizeOf, type TextSize } from './sizes'

function apply(zoom: number) {
  if (inTauri) backend.invoke('set_zoom', { factor: zoom }).catch((e) => console.warn('[data-kitchen] text size', e))
  else document.documentElement.style.zoom = String(zoom)
}

function TextSizeSettings() {
  const s = useStore()
  const z = s.config.textZoom
  return (
    <Section title="Text size" icon={<ALargeSmall size={16} />} id="text-size">
      <Field label="Size of text and controls">
        <Segmented<TextSize> value={sizeOf(z)} onChange={(v) => s.setConfig({ textZoom: TEXT_SIZES[v] })} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} />
      </Field>
      <Muted class="text-base">Now {Math.round(z * 100)}%. View → Zoom In (⌘+) and Zoom Out (⌘−) change it in smaller steps.</Muted>
    </Section>
  )
}

export default defineFeature({
  id: 'appearance',
  title: 'Appearance',
  icon: ALargeSmall,
  builtin: true,
  settings: TextSizeSettings,
  order: 1,
  init: () => {
    let now = store.config.textZoom
    apply(now)
    store.subscribe(() => { if (store.config.textZoom !== now) apply((now = store.config.textZoom)) })
  },
})
