import { Boxes } from 'lucide-preact'
import { SolidosPage } from '../plugins/SolidosPage'
import { defineFeature } from '../types'

export default defineFeature({ id: 'solidos', title: 'SolidOS apps', icon: Boxes, page: SolidosPage, menu: {}, order: 62 })
