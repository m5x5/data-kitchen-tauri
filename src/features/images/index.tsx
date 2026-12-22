import { Images } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'images', title: 'Images', icon: Images, page: lazyPage(() => import('./Page')), order: 62 })
