import { FileText } from 'lucide-preact'
import { DokieliPage } from '../plugins/DokieliPage'
import { defineFeature } from '../types'

export default defineFeature({ id: 'dokieli', title: 'dokieli', icon: FileText, page: DokieliPage, menu: {}, order: 64 })
