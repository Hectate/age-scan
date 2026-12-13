<script setup lang="ts">
import { onMounted } from 'vue'
import { useApp, type Tab } from './stores/app'
import { bytes } from './format'
import ScanView from './views/ScanView.vue'
import TreeView from './views/TreeView.vue'
import TopFilesView from './views/TopFilesView.vue'
import ProgramsView from './views/ProgramsView.vue'
import DupesView from './views/DupesView.vue'
import BasketView from './views/BasketView.vue'
import SettingsView from './views/SettingsView.vue'
import ProgressView from './views/ProgressView.vue'
import DetailsPanel from './components/DetailsPanel.vue'

const app = useApp()
onMounted(() => app.init())

const tabs: { id: Tab; label: string }[] = [
  { id: 'tree', label: 'Tree' },
  { id: 'top', label: 'Top files' },
  { id: 'programs', label: 'Programs' },
  { id: 'dupes', label: 'Duplicates' },
  { id: 'basket', label: 'Archive basket' },
  { id: 'progress', label: 'Progress' },
  { id: 'scan', label: 'Scan' },
  { id: 'settings', label: 'Settings' },
]
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">age-scan <span class="ro" title="This app cannot delete, move or uninstall anything">read-only</span></div>
      <nav>
        <button
          v-for="t in tabs"
          :key="t.id"
          :class="{ active: app.tab === t.id }"
          :disabled="!app.summary && t.id !== 'scan' && t.id !== 'settings'"
          @click="app.tab = t.id"
        >
          {{ t.label }}
        </button>
      </nav>
      <div class="scaninfo" v-if="app.summary">
        <span
          v-if="app.summary.progress.resolvedCount"
          class="saved"
          title="Confirmed by a scan after you resolved items (pending: waiting for a rescan)"
          @click="app.tab = 'progress'"
        >
          freed {{ bytes(app.summary.progress.freedBytes) }}<span v-if="app.summary.progress.pendingBytes" class="muted">
            · {{ bytes(app.summary.progress.pendingBytes) }} pending</span
          >
        </span>
        <span>{{ app.summary.info.root }}</span>
        <span class="muted">scanned {{ new Date(app.summary.info.finishedAt ?? 0).toLocaleString() }}</span>
        <span>{{ bytes(app.summary.info.totalBytes) }} in {{ app.summary.info.fileCount.toLocaleString() }} files</span>
        <template v-for="d in app.summary.drives" :key="d.root">
          <span v-if="d.root.toLowerCase() === app.summary.info.root.slice(0, 3).toLowerCase()" class="free">
            {{ bytes(d.free) }} free of {{ bytes(d.total) }}
          </span>
        </template>
      </div>
      <div v-if="app.scanning && app.scanProgress" class="scanning">
        scanning… {{ app.scanProgress.files.toLocaleString() }} files
      </div>
    </header>
    <div v-if="app.error" class="error" @click="app.error = ''">{{ app.error }} (click to dismiss)</div>
    <main class="main">
      <section class="content">
        <ScanView v-if="app.tab === 'scan'" />
        <TreeView v-else-if="app.tab === 'tree'" />
        <TopFilesView v-else-if="app.tab === 'top'" />
        <ProgramsView v-else-if="app.tab === 'programs'" />
        <DupesView v-else-if="app.tab === 'dupes'" />
        <BasketView v-else-if="app.tab === 'basket'" />
        <ProgressView v-else-if="app.tab === 'progress'" />
        <SettingsView v-else-if="app.tab === 'settings'" />
      </section>
      <aside class="details" v-if="app.summary && ['tree', 'top', 'programs'].includes(app.tab)">
        <DetailsPanel />
      </aside>
    </main>
  </div>
</template>
