import { SlidersHorizontal } from 'lucide-preact'
import { PluginSettingsPage } from '../plugins/SettingsPage'
import { defineFeature } from '../types'

export default defineFeature({ id: 'plugin-settings', title: 'Plugin settings', icon: SlidersHorizontal, page: PluginSettingsPage, menu: {}, order: 66 })
