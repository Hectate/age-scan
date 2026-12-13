<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { useApp } from '../stores/app'
import type { EntryDetails } from '../../../shared/types'
import { bytes, date, age, CATEGORY_LABEL, CATEGORY_COLOR, ACTION_LABEL } from '../format'

const app = useApp()
const api = window.api
const d = ref<EntryDetails | null>(null)
const note = ref('')
const thumb = ref<string | null>(null)
const thumbState = ref<'idle' | 'loading' | 'none'>('idle')
const msg = ref('')

const PREVIEWABLE = /\.(jpe?g|png|gif|bmp|webp|tiff?|heic|heif|mp4|mov|mkv|avi|wmv|m4v|pdf)$/i
const canPreview = computed(() => d.value && !d.value.isDir && PREVIEWABLE.test(d.value.path))

async function load(): Promise<void> {
  msg.value = ''
  thumb.value = null
  thumbState.value = 'idle'
  if (app.selected === null || app.selected < 0) {
    d.value = null
    return
  }
  d.value = await window.api.details(app.selected)
  note.value = d.value.note
}
watch(() => [app.selected, app.version], load, { immediate: true })

async function annotate(status: 'keep' | 'reviewed' | null): Promise<void> {
  if (!d.value) return
  await window.api.annotate(d.value.id, status, note.value)
  await app.loadSummary()
  app.version++
}

async function toggleResolved(on: boolean): Promise<void> {
  if (!d.value) return
  const id = d.value.id
  await api.resolve(id, on)
  await app.loadSummary()
  app.version++
  // keep showing the item even though it may now be hidden from the tree
  app.selected = id
}

async function preview(): Promise<void> {
  if (!d.value) return
  thumbState.value = 'loading'
  thumb.value = await window.api.thumbnail(d.value.id)
  thumbState.value = thumb.value ? 'idle' : 'none'
}

async function addBasket(): Promise<void> {
  if (!d.value) return
  await window.api.basketAdd([d.value.id])
  msg.value = 'Added to the archive basket.'
}
async function addMatching(): Promise<void> {
  if (!d.value) return
  const n = await window.api.basketAddMatching(d.value.id)
  msg.value = `Added ${n.toLocaleString()} matching files to the archive basket.`
}
function showInTree(): void {
  if (!d.value) return
  const id = d.value.id
  app.tab = 'tree'
  setTimeout(() => window.dispatchEvent(new CustomEvent('age-scan:reveal', { detail: id })), 50)
}
</script>

<template>
  <div v-if="!d" class="pad muted">Select a file or folder to see details.</div>
  <div v-else class="pad">
    <div class="path">{{ d.path }}</div>
    <div class="row">
      <span class="chip" :style="{ background: CATEGORY_COLOR[d.category] }">{{ CATEGORY_LABEL[d.category] }}</span>
      <span class="action" :class="d.action">Suggestion: {{ ACTION_LABEL[d.action] }}</span>
    </div>

    <table class="kv">
      <tbody>
        <tr><td>Size</td><td>{{ bytes(d.size) }}<span v-if="d.isDir" class="muted"> · {{ d.fileCount.toLocaleString() }} files</span></td></tr>
        <tr><td>Stale bytes</td><td style="color: var(--warn)">{{ bytes(d.score) }}</td></tr>
        <tr v-if="d.isDir"><td>Typical last use</td><td>{{ date(d.typicalLastUsed) }} <span class="muted">({{ age(d.typicalLastUsed) }} ago, byte-weighted)</span></td></tr>
        <tr><td>{{ d.isDir ? 'Newest use inside' : 'Last used' }}</td><td>{{ date(d.lastUsed) }} <span class="muted">({{ age(d.lastUsed) }} ago)</span></td></tr>
        <tr><td>Modified</td><td>{{ date(d.mtime) }}</td></tr>
        <tr v-if="!d.isDir"><td>Accessed (first seen)</td><td>{{ date(d.baselineAtime) }}</td></tr>
        <tr v-if="!d.isDir"><td>Accessed (now)</td><td>{{ date(d.atime) }}</td></tr>
        <tr><td>Created</td><td>{{ date(d.ctime) }}</td></tr>
      </tbody>
    </table>

    <div v-if="d.program" class="card">
      <div><b>{{ d.program.name }}</b> <span class="muted">{{ d.program.version }}</span></div>
      <div class="muted">{{ d.program.publisher }}</div>
      <div>Installed {{ date(d.program.installDate) }} · last run {{ d.program.lastRun ? date(d.program.lastRun) : 'unknown' }}</div>
      <button style="margin-top: 6px" @click="api.openInstalledApps()">Open Windows "Installed apps" to uninstall…</button>
    </div>

    <div v-for="t in d.tips" :key="t" class="warnbox">{{ t }}</div>

    <div class="btns">
      <button @click="api.reveal(d.id)">Reveal in Explorer</button>
      <button @click="api.copyPath(d.id)">Copy path</button>
      <button v-if="app.tab !== 'tree'" @click="showInTree">Show in tree</button>
    </div>

    <h4>Resolved</h4>
    <label class="resolve" :class="{ on: !!d.resolution }">
      <input type="checkbox" :checked="!!d.resolution" @change="toggleResolved(($event.target as HTMLInputElement).checked)" />
      I've dealt with this
    </label>
    <div class="muted small">
      <template v-if="d.resolution">
        Resolved {{ date(d.resolution.resolvedAt) }} at {{ bytes(d.resolution.sizeAtResolve) }}.
        <template v-if="d.resolution.status === 'pending'">The next scan will show how much space was freed.</template>
        <template v-else-if="d.resolution.status === 'kept'">Still here at the same size (kept).</template>
        <template v-else-if="d.resolution.status === 'reduced'">Reduced: {{ bytes(d.resolution.freed) }} freed.</template>
      </template>
      <template v-else>
        Deleted, uninstalled, archived, or decided to keep: marking it removes it from the ranking now. The next scan
        will show how much space it actually freed. Nothing is changed on disk.
      </template>
    </div>

    <h4>Mark</h4>
    <div class="btns">
      <button :class="{ primary: d.annotation === 'keep' }" @click="annotate(d.annotation === 'keep' ? null : 'keep')">Keep</button>
      <button :class="{ primary: d.annotation === 'reviewed' }" @click="annotate(d.annotation === 'reviewed' ? null : 'reviewed')">Reviewed</button>
    </div>
    <textarea v-model="note" rows="2" placeholder="Note (saved with Keep/Reviewed)" @change="annotate(d.annotation)"></textarea>

    <h4>Archive</h4>
    <div class="btns">
      <button @click="addBasket">Add {{ d.isDir ? 'folder' : 'file' }} to basket</button>
      <button v-if="d.isDir" title="Adds only the files that match the current filter" @click="addMatching">Add matching files</button>
    </div>
    <div v-if="msg" class="note">{{ msg }}</div>

    <div v-if="d.duplicates.length">
      <h4>Duplicates ({{ d.duplicates.length }})</h4>
      <div v-for="p in d.duplicates" :key="p" class="dup">
        <span>{{ p }}</span>
        <button @click="api.revealPath(p)">Reveal</button>
      </div>
    </div>

    <div v-if="canPreview">
      <h4>Preview</h4>
      <button v-if="!thumb && thumbState === 'idle'" @click="preview">Show preview</button>
      <span v-if="thumbState === 'loading'" class="muted">loading…</span>
      <span v-if="thumbState === 'none'" class="muted">No preview available.</span>
      <img v-if="thumb" :src="thumb" class="thumb" />
      <div class="muted small">The preview is cached; the original is read only once. Last-used dates are not affected.</div>
    </div>
  </div>
</template>

<style scoped>
.pad {
  padding: 12px;
}
.path {
  font-family: Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
  margin-bottom: 8px;
}
.row {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 8px;
}
.kv {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 10px;
}
.kv td {
  padding: 2px 0;
  vertical-align: top;
}
.kv td:first-child {
  color: var(--muted);
  width: 140px;
}
.btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0;
}
h4 {
  margin: 14px 0 4px;
  font-size: 12px;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
textarea {
  width: 100%;
  background: var(--panel2);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 4px;
  font: inherit;
}
.dup {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  word-break: break-all;
  margin: 3px 0;
}
.dup span {
  flex: 1;
}
.resolve {
  display: flex;
  gap: 6px;
  align-items: center;
  cursor: pointer;
  font-weight: 600;
}
.resolve.on {
  color: var(--good);
}
.thumb {
  max-width: 100%;
  border-radius: 4px;
  margin-top: 6px;
}
.small {
  font-size: 11px;
  margin-top: 4px;
}
</style>
