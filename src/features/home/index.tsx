import { LayoutDashboard } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'home', title: 'Home dashboard', icon: LayoutDashboard, page: lazyPage(() => import('./Page')), order: 50 })
