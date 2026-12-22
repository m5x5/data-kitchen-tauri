import { CalendarDays } from 'lucide-preact'
import { lazyPage } from '../media/lazy'
import { defineFeature } from '../types'

export default defineFeature({ id: 'calendar', title: 'Calendar', icon: CalendarDays, page: lazyPage(() => import('./Page')), order: 52 })
