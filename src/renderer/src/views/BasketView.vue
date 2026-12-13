<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue'
import type { BasketItem } from '../../../shared/types'
import type { StageResult } from '../../../preload/index'
import { bytes } from '../format'

const api = window.api
const items = shallowRef<BasketItem[]>([])
const loading = ref(false)
const staging = ref('')
const hashes = ref(true)
const busy = ref(false)
const progress = ref<{ done: number; total: number } | null>(null)
const result = ref<StageResult | null>(null)
const err = ref('')
const msg = ref('')

async function load(): Promise<void> {
  loading.value = true
  items.value = await api.basketList()
  loading.value = false
}
let off: (() => void) | undefined
onMounted(async () => {
  staging.value = await api.basketDefaultStaging()
  off = api.onBasketProgress((p) => (progress.value = p))
  await load()
})
onUnmounted(() => off?.())

const totalSize = (): number => items.value.reduce((a, i) => a + i.size, 0)
const totalFiles = (): number => items.value.reduce((a, i) => a + i.files, 0)

async function forget(p: string): Promise<void> {
  await api.basketForget([p])
  await load()
}
async function pick(): Promise<void> {
  const p = await api.basketPickFolder()
  if (p) staging.value = p
}
async function build(): Promise<void> {
  err.value = ''
  result.value = null
  busy.value = true
  try {
    result.value = await api.basketBuildStaging(staging.value, hashes.value)
  } catch (e) {
    err.value = String(e)
  } finally {
    busy.value = false
    progress.value = null
  }
}
async function exportManifest(): Promise<void> {
  busy.value = true
  try {
    const r = await api.basketExportManifest(hashes.value)
    if (r) msg.value = `Wrote ${r.files.toLocaleString()} files to ${r.file}`
  } catch (e) {
    err.value = String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page">
    <h2>Archive basket</h2>
    <div class="note">
      Collect the files you want to move to the archive machine. Then either export a manifest (a list of files) or
      build a <b>staging folder of hardlinks</b> to point your torrent client at. A hardlink is a second name for the
      same data: it takes no extra space, and nothing is moved or deleted. Once the transfer is verified, delete the
      originals and the staging folder yourself. The space is freed only when both are gone.
    </div>

    <table class="list">
      <thead>
        <tr><th>Path</th><th class="num">Files</th><th class="num">Size</th><th></th></tr>
      </thead>
      <tbody>
        <tr v-for="i in items" :key="i.path">
          <td style="word-break: break-all">{{ i.path }}</td>
          <td class="num">{{ i.files.toLocaleString() }}</td>
          <td class="num">{{ bytes(i.size) }}</td>
          <td style="white-space: nowrap">
            <button @click="api.revealPath(i.path)">Reveal</button>
            <button title="Removes it from this list only" @click="forget(i.path)">Remove from list</button>
          </td>
        </tr>
        <tr v-if="!items.length && !loading">
          <td colspan="4" class="muted">The basket is empty. Add files or folders from the Tree, Top files or Duplicates views.</td>
        </tr>
        <tr v-if="loading"><td colspan="4" class="muted">Counting files…</td></tr>
      </tbody>
      <tfoot v-if="items.length">
        <tr><td><b>Total</b></td><td class="num">{{ totalFiles().toLocaleString() }}</td><td class="num">{{ bytes(totalSize()) }}</td><td></td></tr>
      </tfoot>
    </table>

    <div class="card" style="margin-top: 16px">
      <label><input v-model="hashes" type="checkbox" /> Include BLAKE3 hashes in the manifest (reads every file once; lets you verify the copies on the archive machine)</label>
      <h3>Staging folder</h3>
      <div style="display: flex; gap: 6px; align-items: center">
        <input v-model="staging" style="width: 420px" />
        <button @click="pick">Browse…</button>
        <button class="primary" :disabled="busy || !items.length" @click="build">Build staging folder</button>
        <button :disabled="busy || !items.length" @click="exportManifest">Export manifest only…</button>
      </div>
      <div class="muted" style="margin-top: 4px">
        The folder must be new or empty and on the same drive as the files. Files on other drives are listed in the
        manifest but not linked.
      </div>
      <div v-if="progress">
        {{ progress.done.toLocaleString() }} / {{ progress.total.toLocaleString() }}
        <div class="progress"><div :style="{ width: (progress.done / progress.total) * 100 + '%' }"></div></div>
      </div>
      <div v-if="result" class="note">
        Linked {{ result.linked.toLocaleString() }} files ({{ bytes(result.bytes) }}).
        <span v-if="result.skippedExisting">Skipped {{ result.skippedExisting }} that already existed. </span>
        <span v-if="result.otherVolume">{{ result.otherVolume }} on another drive (manifest only). </span>
        <span v-if="result.failed">{{ result.failed }} failed (see manifest). </span>
        <div>Manifest: {{ result.manifestFile }} <button @click="api.revealPath(result.manifestFile)">Reveal</button></div>
      </div>
      <div v-if="msg" class="note">{{ msg }}</div>
      <div v-if="err" class="warnbox">{{ err }}</div>
    </div>
  </div>
</template>
