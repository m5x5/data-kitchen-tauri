import { Search } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'search', title: 'Web search', icon: Search, page: lazyPage(() => import('./Page')), order: 55 })
