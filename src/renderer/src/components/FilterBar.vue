<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useApp } from '../stores/app'
import { CATEGORIES, EMPTY_FILTER, type Category, type Filter } from '../../../shared/types'
import { CATEGORY_LABEL, CATEGORY_COLOR, bytes } from '../format'

const app = useApp()
const f = ref<Filter>(structuredClone(JSON.parse(JSON.stringify(app.filter))))
const extInput = ref(f.value.exts.join(', '))
const minSizeMB = ref(f.value.minSize / 1e6)

watch(
  () => app.filter,
  (v) => {
    f.value = JSON.parse(JSON.stringify(v))
    extInput.value = v.exts.join(', ')
    minSizeMB.value = v.minSize / 1e6
  },
)

const TYPE_GROUPS: Record<string, string[]> = {
  Images: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'tif', 'tiff', 'webp', 'heic', 'heif', 'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'psd'],
  Video: ['mp4', 'mkv', 'mov', 'avi', 'wmv', 'm4v', 'mpg', 'mpeg', 'webm', 'mts', 'm2ts'],
  Audio: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma'],
  Archives: ['zip', '7z', 'rar', 'tar', 'gz', 'iso', 'img'],
  Installers: ['exe', 'msi', 'msix', 'appx'],
  'Disk images / VMs': ['iso', 'img', 'vhd', 'vhdx', 'vmdk', 'vdi'],
}

let timer: ReturnType<typeof setTimeout> | undefined
function apply(delay = 0): void {
  clearTimeout(timer)
  timer = setTimeout(() => {
    f.value.exts = extInput.value
      .split(/[\s,;]+/)
      .map((s) => s.trim().replace(/^\*?\./, '').toLowerCase())
      .filter(Boolean)
    f.value.minSize = Math.max(0, Number(minSizeMB.value) || 0) * 1e6
    void app.applyView({ filter: JSON.parse(JSON.stringify(f.value)) })
  }, delay)
}

function toggleCat(c: Category): void {
  const s = new Set(f.value.categories)
  if (s.has(c)) s.delete(c)
  else s.add(c)
  f.value.categories = [...s]
  apply()
}

function setGroup(name: string): void {
  extInput.value = name ? TYPE_GROUPS[name].join(', ') : ''
  apply()
}

function clear(): void {
  f.value = structuredClone(EMPTY_FILTER)
  extInput.value = ''
  minSizeMB.value = 0
  apply()
}

const topExts = computed(() => app.summary?.extensions.slice(0, 60) ?? [])
</script>

<template>
  <div class="toolbar filterbar">
    <input v-model="f.name" placeholder="Search file names…" style="width: 180px" @input="apply(400)" />
    <select @change="setGroup(($event.target as HTMLSelectElement).value)" title="File type group">
      <option value="">Type: any</option>
      <option v-for="(_, g) in TYPE_GROUPS" :key="g" :value="g">{{ g }}</option>
    </select>
    <input
      v-model="extInput"
      list="exts"
      placeholder="extensions: jpg, mp4"
      style="width: 170px"
      title="Comma-separated extensions"
      @change="apply()"
      @keyup.enter="apply()"
    />
    <datalist id="exts">
      <option v-for="e in topExts" :key="e.ext" :value="e.ext">{{ bytes(e.bytes) }}</option>
    </datalist>
    <label>≥ <input v-model.number="minSizeMB" type="number" min="0" style="width: 70px" @change="apply()" /> MB</label>
    <label title="Only files not used for at least this many days">
      idle ≥ <input v-model.number="f.minIdleDays" type="number" min="0" style="width: 60px" @change="apply()" /> d
    </label>
    <label title="Only files used within this many days">
      idle ≤ <input v-model.number="f.maxIdleDays" type="number" min="0" style="width: 60px" @change="apply()" /> d
    </label>
    <label><input v-model="f.hideKept" type="checkbox" @change="apply()" /> hide "keep"</label>
    <label title="Items you marked resolved are left out of sizes and rankings"><input v-model="f.hideResolved" type="checkbox" @change="apply()" /> hide resolved</label>
    <span class="cats">
      <span
        v-for="c in CATEGORIES"
        :key="c"
        class="chip catchip"
        :class="{ off: f.categories.length && !f.categories.includes(c) }"
        :style="{ background: CATEGORY_COLOR[c] }"
        @click="toggleCat(c)"
        >{{ CATEGORY_LABEL[c] }}</span
      >
    </span>
    <button @click="clear">Clear</button>
    <span v-if="app.busy" class="muted">computing…</span>
  </div>
</template>

<style scoped>
.catchip {
  cursor: pointer;
  margin-right: 3px;
  user-select: none;
}
.catchip.off {
  opacity: 0.3;
}
label {
  color: var(--muted);
  white-space: nowrap;
}
</style>
