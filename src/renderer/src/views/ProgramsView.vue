<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useApp } from '../stores/app'
import type { ProgramInfo } from '../../../shared/types'
import { bytes, ago } from '../format'

const app = useApp()
const api = window.api
const progs = shallowRef<ProgramInfo[]>([])
const sortKey = ref<keyof ProgramInfo>('score')
const desc = ref(true)
const q = ref('')

async function load(): Promise<void> {
  progs.value = await api.programs()
}
onMounted(load)
watch(() => app.version, load)

function sortBy(k: keyof ProgramInfo): void {
  if (sortKey.value === k) desc.value = !desc.value
  else {
    sortKey.value = k
    desc.value = k !== 'name' && k !== 'publisher'
  }
}

const rows = computed(() => {
  const s = q.value.toLowerCase()
  const list = progs.value.filter((p) => !s || p.name.toLowerCase().includes(s) || p.publisher.toLowerCase().includes(s))
  const k = sortKey.value
  return [...list].sort((a, b) => {
    const x = a[k] ?? 0
    const y = b[k] ?? 0
    const c = typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number)
    return desc.value ? -c : c
  })
})

function select(p: ProgramInfo): void {
  if (p.entryId !== null) app.selected = p.entryId
}
</script>

<template>
  <div class="toolbar">
    <input v-model="q" placeholder="Filter programs…" style="width: 220px" />
    <span class="muted">{{ rows.length }} installed programs (from the registry)</span>
    <span v-if="!app.summary?.prefetch" class="muted">· "Last run" needs the app to be run as administrator</span>
    <button style="margin-left: auto" @click="api.openInstalledApps()">Open Windows "Installed apps"</button>
  </div>
  <div class="scroller">
    <table class="list">
      <thead>
        <tr>
          <th @click="sortBy('name')">Name</th>
          <th @click="sortBy('publisher')">Publisher</th>
          <th class="num" @click="sortBy('measuredSize')" title="Measured size of the install folder">Size</th>
          <th class="num" @click="sortBy('score')">Stale</th>
          <th class="num" @click="sortBy('installDate')">Installed</th>
          <th class="num" @click="sortBy('lastRun')">Last run</th>
          <th class="num" title="Byte-weighted: when most of the install was last used" @click="sortBy('lastUsed')">Typical last use</th>
          <th>Location</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="p in rows" :key="p.id" :class="{ sel: p.entryId !== null && app.selected === p.entryId }" @click="select(p)">
          <td>{{ p.name }} <span class="muted">{{ p.version }}</span></td>
          <td class="muted">{{ p.publisher }}</td>
          <td class="num" :title="'registry estimate: ' + bytes(p.estimatedSize)">
            {{ p.measuredSize ? bytes(p.measuredSize) : '~' + bytes(p.estimatedSize) }}
          </td>
          <td class="num" style="color: var(--warn)">{{ bytes(p.score) }}</td>
          <td class="num">{{ p.installDate ? new Date(p.installDate).toLocaleDateString() : '—' }}</td>
          <td class="num">{{ ago(p.lastRun) }}</td>
          <td class="num">{{ ago(p.lastUsed) }}</td>
          <td class="muted" style="font-size: 11px">{{ p.installLocation || 'unknown' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
