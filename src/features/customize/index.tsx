/** Menus and plugins from RDF (src/features/plugins/) with the Customize page. */
import { Puzzle } from 'lucide-preact'
import { CustomizePage } from '../plugins/Customize'
import { plugins } from '../plugins/state'
import { defineFeature } from '../types'

export default defineFeature({
  id: 'customize',
  title: 'Customize',
  icon: Puzzle,
  page: CustomizePage,
  menu: { label: 'Customize Menus and Plugins…' },
  order: 60,
  init: () => plugins.init(),
})
