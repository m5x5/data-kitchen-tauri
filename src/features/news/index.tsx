import { Newspaper } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'news', title: 'News', icon: Newspaper, page: lazyPage(() => import('./Page')), order: 51 })
