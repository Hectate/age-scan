<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useApp } from '../stores/app'
import type { Resolution, ResolutionLedger } from '../../../shared/types'
import { bytes, date, CATEGORY_LABEL, CATEGORY_COLOR } from '../format'

const app = useApp()
const api = window.api
const ledger = shallowRef<ResolutionLedger | null>(null)
const showKept = ref(true)

async function load(): Promise<void> {
  ledger.value = await api.ledger()
}
onMounted(load)
watch(() => app.version, load)

const STATUS: Record<Resolution['status'], { label: string; color: string; hint: string }> = {
  pending: { label: 'pending', color: '#e5a33b', hint: 'No scan since you resolved it. Rescan to confirm.' },
  removed: { label: 'removed', color: '#3fbf8f', hint: 'Gone in a later scan: all of it freed.' },
  reduced: { label: 'reduced', color: '#56c2d6', hint: 'Smaller in a later scan.' },
  kept: { label: 'kept', color: '#8a8f98', hint: 'Still there at the same size: you decided to keep it.' },
  unknown: { label: 'other drive', color: '#5b6170', hint: 'The open scan is of a different drive or folder.' },
}

const rows = computed(() => (ledger.value?.items ?? []).filter((r) => showKept.value || r.status !== 'kept'))

const history = computed(() => {
  const root = app.summary?.info.root.slice(0, 3).toLowerCase()
  return (ledger.value?.freeHistory ?? []).filter((h) => h.root.slice(0, 3).toLowerCase() === root)
})
const freeChange = computed(() => {
  const h = history.value
  return h.length >= 2 ? h[h.length - 1].freeBytes - h[0].freeBytes : null
})

async function unresolve(p: string): Promise<void> {
  await api.forgetResolution(p)
  await app.loadSummary()
  app.version++
}
async function showInTree(p: string): Promise<void> {
  const id = await api.findPath(p)
  if (id < 0) return
  if (app.filter.hideResolved) await app.applyView({ filter: { ...JSON.parse(JSON.stringify(app.filter)), hideResolved: false } })
  app.selected = id
  app.tab = 'tree'
  setTimeout(() => window.dispatchEvent(new CustomEvent('age-scan:reveal', { detail: id })), 50)
}
</script>

<template>
  <div class="page">
    <h2>Progress</h2>
    <div v-if="ledger" class="cards">
      <div class="card stat">
        <div class="big" style="color: var(--good)">{{ bytes(ledger.freedBytes) }}</div>
        <div class="muted">freed, confirmed by a rescan</div>
      </div>
      <div class="card stat">
        <div class="big" style="color: var(--warn)">{{ bytes(ledger.pendingBytes) }}</div>
        <div class="muted">resolved, waiting for a rescan</div>
      </div>
      <div class="card stat">
        <div class="big">{{ ledger.resolvedCount.toLocaleString() }}</div>
        <div class="muted">items resolved ({{ bytes(ledger.resolvedBytes) }} when marked)</div>
      </div>
      <div v-if="freeChange !== null" class="card stat">
        <div class="big" :style="{ color: freeChange >= 0 ? 'var(--good)' : 'var(--bad)' }">
          {{ freeChange >= 0 ? '+' : '−' }}{{ bytes(Math.abs(freeChange)) }}
        </div>
        <div class="muted">free space since the first scan</div>
      </div>
    </div>
    <div class="muted">
      Items count as freed once a scan after you resolved them shows them gone or smaller. A resolved folder and things
      inside it are counted once. The free-space change also includes anything else that happened on the drive, such as
      updates, downloads or Windows cleanup.
    </div>

    <h3>Free space by scan</h3>
    <table v-if="history.length" class="list" style="max-width: 640px">
      <thead><tr><th>Scan finished</th><th class="num">Free</th><th class="num">Change</th><th style="width: 200px"></th></tr></thead>
      <tbody>
        <tr v-for="(h, i) in history" :key="h.scanId">
          <td>{{ date(h.finishedAt) }}</td>
          <td class="num">{{ bytes(h.freeBytes) }}</td>
          <td class="num">
            <template v-if="i > 0">{{ h.freeBytes >= history[i - 1].freeBytes ? '+' : '−' }}{{ bytes(Math.abs(h.freeBytes - history[i - 1].freeBytes)) }}</template>
          </td>
          <td><div class="bar"><div :style="{ width: (h.freeBytes / h.totalBytes) * 100 + '%', background: 'var(--good)' }"></div></div></td>
        </tr>
      </tbody>
    </table>
    <div v-else class="muted">Free space is recorded with each new scan.</div>

    <h3>Resolved items</h3>
    <label class="muted"><input v-model="showKept" type="checkbox" /> show items you kept</label>
    <table class="list" style="margin-top: 6px">
      <thead>
        <tr>
          <th>Path</th>
          <th>Category</th>
          <th>Resolved</th>
          <th class="num">Size then</th>
          <th class="num">Size now</th>
          <th class="num">Freed</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.path" :class="{ nested: r.nested }">
          <td class="path" :title="r.nested ? 'Inside another resolved folder: not counted again in the totals' : ''">
            <span v-if="r.nested" class="muted">↳ </span>{{ r.path }}
          </td>
          <td><span class="chip" :style="{ background: CATEGORY_COLOR[r.category] }">{{ CATEGORY_LABEL[r.category] }}</span></td>
          <td>{{ date(r.resolvedAt) }}</td>
          <td class="num">{{ bytes(r.sizeAtResolve) }}</td>
          <td class="num">{{ r.currentSize === null ? '—' : bytes(r.currentSize) }}</td>
          <td class="num" style="color: var(--good)">{{ r.freed ? bytes(r.freed) : '' }}</td>
          <td><span class="chip" :style="{ background: STATUS[r.status].color }" :title="STATUS[r.status].hint">{{ STATUS[r.status].label }}</span></td>
          <td style="white-space: nowrap">
            <button v-if="r.status !== 'removed'" @click="api.revealPath(r.path)">Reveal</button>
            <button v-if="r.status !== 'removed' && r.status !== 'unknown'" @click="showInTree(r.path)">Show in tree</button>
            <button title="Removes the resolved mark (database only)" @click="unresolve(r.path)">Un-resolve</button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td colspan="8" class="muted">Nothing resolved yet. Tick "I've dealt with this" in the details panel when you finish with an item.</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.cards {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.stat {
  min-width: 200px;
}
.big {
  font-size: 24px;
  font-weight: 600;
}
.path {
  font-family: Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
}
tr.nested td {
  opacity: 0.7;
}
td button {
  margin-left: 4px;
}
</style>
