import { Clapperboard } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'movies', title: 'Movies', icon: Clapperboard, page: lazyPage(() => import('./Page')), order: 60 })
