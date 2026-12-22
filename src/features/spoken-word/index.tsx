import { Mic } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'spoken-word', title: 'Spoken word', icon: Mic, page: lazyPage(() => import('./Page')), order: 61 })
