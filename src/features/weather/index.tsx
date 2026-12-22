import { CloudSun } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'weather', title: 'Weather', icon: CloudSun, page: lazyPage(() => import('./Page')), order: 53 })
