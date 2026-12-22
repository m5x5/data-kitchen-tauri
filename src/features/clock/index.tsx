import { Clock } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'clock', title: 'Clock', icon: Clock, page: lazyPage(() => import('./Page')), order: 54 })
