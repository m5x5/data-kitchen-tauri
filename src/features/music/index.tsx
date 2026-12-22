import { Music } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'music', title: 'Music', icon: Music, page: lazyPage(() => import('./Page')), order: 59 })
