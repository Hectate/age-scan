<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useApp } from '../stores/app'
import type { ScanInfo } from '../../../shared/types'
import { bytes } from '../format'

const app = useApp()
const api = window.api
const drives = ref<{ root: string; total: number; free: number }[]>([])
const scans = ref<ScanInfo[]>([])

async function load(): Promise<void> {
  drives.value = await api.drives()
  scans.value = await api.scans()
}
onMounted(load)

async function pickFolder(): Promise<void> {
  const p = await api.pickScanFolder()
  if (p) await app.startScan(p)
}
async function open(id: number): Promise<void> {
  await api.openScan(id)
}
async function cancel(): Promise<void> {
  await api.cancelScan()
  app.scanning = false
}
</script>

<template>
  <div class="page">
    <h2>Scan</h2>
    <div class="note">
      Scanning only lists files and their dates. It never opens, changes, moves or deletes anything. A full scan of a
      large drive takes a few minutes. Run the app as administrator to include protected folders and program last-run
      times (Prefetch).
    </div>

    <h3>Drives</h3>
    <table class="list" style="max-width: 700px">
      <thead>
        <tr><th>Drive</th><th class="num">Size</th><th class="num">Free</th><th></th><th></th></tr>
      </thead>
      <tbody>
        <tr v-for="d in drives" :key="d.root">
          <td>{{ d.root }}</td>
          <td class="num">{{ bytes(d.total) }}</td>
          <td class="num">{{ bytes(d.free) }}</td>
          <td style="width: 200px">
            <div class="bar"><div :style="{ width: ((d.total - d.free) / d.total) * 100 + '%', background: 'var(--accent)' }"></div></div>
          </td>
          <td><button class="primary" :disabled="app.scanning" @click="app.startScan(d.root)">Scan {{ d.root }}</button></td>
        </tr>
      </tbody>
    </table>
    <p><button :disabled="app.scanning" @click="pickFolder">Scan a folder…</button></p>

    <div v-if="app.scanning" class="card">
      <b>Scanning…</b>
      <div v-if="app.scanProgress">
        {{ app.scanProgress.files.toLocaleString() }} files · {{ app.scanProgress.dirs.toLocaleString() }} folders ·
        {{ bytes(app.scanProgress.bytes) }} · {{ (app.scanProgress.elapsedMs / 1000).toFixed(0) }} s
        <div class="muted" style="word-break: break-all">{{ app.scanProgress.currentPath }}</div>
      </div>
      <button style="margin-top: 6px" @click="cancel">Cancel</button>
    </div>

    <h3>Previous scans</h3>
    <table class="list" style="max-width: 900px">
      <thead>
        <tr><th>Root</th><th>Finished</th><th class="num">Files</th><th class="num">Size</th><th class="num">Denied folders</th><th></th></tr>
      </thead>
      <tbody>
        <tr v-for="s in scans" :key="s.id" :class="{ sel: app.summary?.info.id === s.id }">
          <td>{{ s.root }}</td>
          <td>{{ new Date(s.finishedAt ?? 0).toLocaleString() }}</td>
          <td class="num">{{ s.fileCount.toLocaleString() }}</td>
          <td class="num">{{ bytes(s.totalBytes) }}</td>
          <td class="num">{{ s.deniedCount }}</td>
          <td>
            <button v-if="app.summary?.info.id !== s.id" @click="open(s.id)">Open</button>
            <span v-else class="muted">open</span>
          </td>
        </tr>
        <tr v-if="!scans.length"><td colspan="6" class="muted">No scans yet.</td></tr>
      </tbody>
    </table>
  </div>
</template>
