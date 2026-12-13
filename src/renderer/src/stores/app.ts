import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { Summary } from '../../../preload/index'
import { DEFAULT_SETTINGS, EMPTY_FILTER, type Filter, type RankSettings, type ScanProgress } from '../../../shared/types'

export type Tab = 'scan' | 'tree' | 'top' | 'programs' | 'dupes' | 'basket' | 'progress' | 'settings'

export const useApp = defineStore('app', () => {
  const tab = ref<Tab>('tree')
  const summary = shallowRef<Summary | null>(null)
  const settings = ref<RankSettings>(structuredClone(DEFAULT_SETTINGS))
  const filter = ref<Filter>(structuredClone(EMPTY_FILTER))
  const selected = ref<number | null>(null)
  /** bumps whenever the ranking/filter result changes; views reload on change */
  const version = ref(0)
  const scanProgress = ref<ScanProgress | null>(null)
  const scanning = ref(false)
  const error = ref('')
  const busy = ref(false)

  async function loadSummary(): Promise<void> {
    try {
      summary.value = await window.api.summary()
    } catch {
      summary.value = null
    }
  }

  async function init(): Promise<void> {
    const v = await window.api.getView()
    settings.value = v.settings
    filter.value = v.filter
    await loadSummary()
    if (!summary.value) tab.value = 'scan'
    version.value++ // views that mounted before the summary arrived reload now
    window.api.onScanProgress((p) => {
      scanProgress.value = p
      scanning.value = !p.done
    })
    window.api.onScanError((e) => {
      scanning.value = false
      error.value = 'Scan failed: ' + e
    })
    window.api.onIndexChanged(async () => {
      scanning.value = false
      selected.value = null
      await loadSummary()
      version.value++
      tab.value = 'tree'
    })
  }

  async function applyView(patch: { settings?: RankSettings; filter?: Filter }): Promise<void> {
    busy.value = true
    try {
      if (patch.settings) settings.value = patch.settings
      if (patch.filter) filter.value = patch.filter
      await window.api.setView(JSON.parse(JSON.stringify(patch)))
      await loadSummary()
      version.value++
    } finally {
      busy.value = false
    }
  }

  async function startScan(root: string): Promise<void> {
    error.value = ''
    scanning.value = true
    scanProgress.value = null
    try {
      await window.api.startScan(root)
    } catch (e) {
      scanning.value = false
      error.value = String(e)
    }
  }

  return { tab, summary, settings, filter, selected, version, scanProgress, scanning, error, busy, init, loadSummary, applyView, startScan }
})
