<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue'
import { useApp } from '../stores/app'
import type { TreeRow } from '../../../shared/types'
import FilterBar from '../components/FilterBar.vue'
import EntryRow from '../components/EntryRow.vue'
import { bytes } from '../format'

const app = useApp()
const rows = shallowRef<TreeRow[]>([])
const limit = ref(500)

async function load(): Promise<void> {
  rows.value = await window.api.topFiles(limit.value)
}
onMounted(load)
watch(() => [app.version, limit.value], load)

async function exportCsv(): Promise<void> {
  await window.api.exportCsv(
    rows.value.map((r) => ({ path: r.name, size: r.size, score: r.score, lastUsed: r.lastUsed, category: r.category })),
  )
}
const total = (): number => rows.value.reduce((a, r) => a + r.score, 0)
</script>

<template>
  <FilterBar />
  <div class="grid-head">
    <div>Individual files, highest stale bytes first</div>
    <div class="num">Size</div>
    <div class="num">Stale</div>
    <div></div>
    <div class="num">Last used</div>
    <div>Category</div>
    <div>Suggestion</div>
  </div>
  <div class="scroller">
    <EntryRow
      v-for="r in rows"
      :key="r.id"
      :row="r"
      :depth="0"
      :show-twisty="false"
      :selected="app.selected === r.id"
      :max-score="rows[0]?.score ?? 1"
      :filtered="false"
      @select="app.selected = r.id"
    />
  </div>
  <div class="toolbar" style="border-top: 1px solid var(--line); border-bottom: none">
    <span class="muted">{{ rows.length }} files · {{ bytes(total()) }} stale</span>
    <label class="muted">show
      <select v-model.number="limit">
        <option :value="200">200</option>
        <option :value="500">500</option>
        <option :value="2000">2000</option>
      </select>
    </label>
    <button style="margin-left: auto" @click="exportCsv">Export to CSV</button>
  </div>
</template>
