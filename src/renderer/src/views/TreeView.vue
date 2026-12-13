<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch, nextTick } from 'vue'
import { useApp } from '../stores/app'
import type { TreeRow } from '../../../shared/types'
import FilterBar from '../components/FilterBar.vue'
import EntryRow from '../components/EntryRow.vue'
import { bytes } from '../format'

const app = useApp()
const ROW_H = 26

interface Flat {
  row: TreeRow
  depth: number
  more?: { count: number; size: number }
}

const childCache = new Map<number, { rows: TreeRow[]; hiddenCount: number; hiddenSize: number }>()
const expanded = ref(new Set<number>([0]))
const flat = shallowRef<Flat[]>([])
const scrollTop = ref(0)
const viewH = ref(600)
const scroller = ref<HTMLElement | null>(null)

const filtered = computed(() => {
  const f = app.filter
  const hidingResolved = f.hideResolved && (app.summary?.progress.resolvedCount ?? 0) > 0
  return !!(f.exts.length || f.categories.length || f.minSize || f.minIdleDays || f.maxIdleDays || f.name.trim() || f.hideKept || hidingResolved)
})

async function loadChildren(id: number): Promise<void> {
  if (!childCache.has(id)) childCache.set(id, await window.api.children(id))
}

async function rebuild(): Promise<void> {
  const s = app.summary
  if (!s) return
  const out: Flat[] = []
  const walk = async (row: TreeRow, depth: number): Promise<void> => {
    out.push({ row, depth })
    if (!row.isDir || !expanded.value.has(row.id)) return
    await loadChildren(row.id)
    const c = childCache.get(row.id)!
    for (const r of c.rows) await walk(r, depth + 1)
    if (c.hiddenCount)
      out.push({
        row: { ...row, id: -row.id - 1, name: '' },
        depth: depth + 1,
        more: { count: c.hiddenCount, size: c.hiddenSize },
      })
  }
  await walk(s.root, 0)
  flat.value = out
}

async function refresh(): Promise<void> {
  childCache.clear()
  await rebuild()
}

async function toggle(row: TreeRow): Promise<void> {
  if (!row.isDir || !row.hasChildren) return
  const s = new Set(expanded.value)
  if (s.has(row.id)) s.delete(row.id)
  else s.add(row.id)
  expanded.value = s
  await rebuild()
}

/** Expand the path to an entry and scroll it into view (used by "show in tree"). */
async function reveal(id: number): Promise<void> {
  const chain = await window.api.pathToRoot(id)
  const s = new Set(expanded.value)
  for (const c of chain.slice(0, -1)) s.add(c)
  expanded.value = s
  await rebuild()
  const i = flat.value.findIndex((f) => f.row.id === id)
  if (i >= 0 && scroller.value) scroller.value.scrollTop = Math.max(0, i * ROW_H - viewH.value / 2)
}

const maxScore = computed(() => {
  let m = 0
  for (const f of flat.value) if (f.depth > 0 && f.row.score > m) m = f.row.score
  return m
})

const start = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_H) - 10))
const visible = computed(() => flat.value.slice(start.value, start.value + Math.ceil(viewH.value / ROW_H) + 20))

function onScroll(e: Event): void {
  scrollTop.value = (e.target as HTMLElement).scrollTop
}

function onKey(e: KeyboardEvent): void {
  const i = flat.value.findIndex((f) => f.row.id === app.selected)
  if (i < 0) return
  const cur = flat.value[i].row
  if (e.key === 'ArrowDown' && i + 1 < flat.value.length) app.selected = flat.value[i + 1].row.id
  else if (e.key === 'ArrowUp' && i > 0) app.selected = flat.value[i - 1].row.id
  else if (e.key === 'ArrowRight' && cur.isDir && !expanded.value.has(cur.id)) void toggle(cur)
  else if (e.key === 'ArrowLeft') {
    if (cur.isDir && expanded.value.has(cur.id)) void toggle(cur)
    else if (cur.parentId >= 0) app.selected = cur.parentId
  } else return
  e.preventDefault()
  void nextTick(() => {
    const j = flat.value.findIndex((f) => f.row.id === app.selected)
    const el = scroller.value
    if (!el || j < 0) return
    if (j * ROW_H < el.scrollTop) el.scrollTop = j * ROW_H
    else if ((j + 1) * ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = (j + 1) * ROW_H - el.clientHeight
  })
}

async function exportVisible(): Promise<void> {
  const rows = flat.value.filter((f) => !f.more && f.depth > 0)
  const out = []
  for (const f of rows) {
    const d = await window.api.details(f.row.id)
    out.push({ path: d.path, size: f.row.matchSize, score: f.row.score, lastUsed: f.row.lastUsed, category: f.row.category })
  }
  await window.api.exportCsv(out)
}

onMounted(async () => {
  if (scroller.value) {
    viewH.value = scroller.value.clientHeight
    new ResizeObserver(() => (viewH.value = scroller.value?.clientHeight ?? 600)).observe(scroller.value)
  }
  await refresh()
  window.addEventListener('age-scan:reveal', ((e: CustomEvent<number>) => void reveal(e.detail)) as EventListener)
})
watch(() => app.version, refresh)
</script>

<template>
  <FilterBar />
  <div class="grid-head">
    <div>Name <span class="muted">(sorted by stale bytes)</span></div>
    <div class="num" :title="filtered ? 'Size of what matches the filter (resolved items excluded)' : ''">{{ filtered ? 'Remaining' : 'Size' }}</div>
    <div class="num" title="size × staleness × category weight">Stale</div>
    <div></div>
    <div class="num" title="Folders: byte-weighted typical last use (hover a row for the newest use inside)">Last used</div>
    <div>Category</div>
    <div>Suggestion</div>
  </div>
  <div ref="scroller" class="scroller" tabindex="0" @scroll="onScroll" @keydown="onKey">
    <div :style="{ height: flat.length * ROW_H + 'px', position: 'relative' }">
      <div :style="{ position: 'absolute', top: start * ROW_H + 'px', left: 0, right: 0 }">
        <template v-for="f in visible" :key="f.row.id">
          <div v-if="f.more" class="grid-row muted" :style="{ paddingLeft: f.depth * 16 + 34 + 'px' }">
            … {{ f.more.count.toLocaleString() }} more smaller items ({{ bytes(f.more.size) }})
          </div>
          <EntryRow
            v-else
            :row="f.row"
            :depth="f.depth"
            :expanded="expanded.has(f.row.id)"
            :selected="app.selected === f.row.id"
            :max-score="f.depth === 0 ? f.row.score : maxScore"
            :filtered="filtered"
            @toggle="toggle(f.row)"
            @select="app.selected = f.row.id"
          />
        </template>
      </div>
    </div>
  </div>
  <div class="toolbar" style="border-top: 1px solid var(--line); border-bottom: none">
    <span class="muted">{{ flat.length.toLocaleString() }} rows shown · double-click or → to expand</span>
    <button style="margin-left: auto" @click="exportVisible">Export visible rows to CSV</button>
  </div>
</template>
