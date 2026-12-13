<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { DupGroup, DupProgress } from '../../../shared/types'
import { bytes, date } from '../format'

const api = window.api
type Kind = DupGroup['kind']
const kind = ref<Kind>('exact')
const groups = shallowRef<DupGroup[]>([])
const total = ref(0)
const page = ref(0)
const PAGE = 50
const summary = ref<{ kind: string; groups: number; wasted: number }[]>([])
const progress = ref<DupProgress | null>(null)
const running = ref(false)
const err = ref('')
const minSizeMB = ref(1)
const includePrograms = ref(false)
const sameBits = ref(6)
const relatedBits = ref(18)
const compare = ref<Record<string, { thumb: string | null; info: Record<string, unknown> | null }>>({})
const msg = ref('')

async function load(): Promise<void> {
  const r = await api.dupes(kind.value, page.value * PAGE, PAGE)
  groups.value = r.groups
  total.value = r.total
  summary.value = await api.dupSummary()
}
const offs: (() => void)[] = []
onMounted(() => {
  void load()
  offs.push(api.onDupProgress((p) => (progress.value = p)))
  offs.push(
    api.onDupDone(() => {
      running.value = false
      progress.value = null
      void load()
    }),
  )
  offs.push(
    api.onDupError((e) => {
      running.value = false
      err.value = e
    }),
  )
})
onUnmounted(() => offs.forEach((f) => f()))
watch([kind, page], load)

async function startExact(): Promise<void> {
  err.value = ''
  running.value = true
  try {
    await api.startDupes(Math.max(0, minSizeMB.value) * 1e6, includePrograms.value)
  } catch (e) {
    running.value = false
    err.value = String(e)
  }
}
async function startMedia(): Promise<void> {
  err.value = ''
  running.value = true
  try {
    await api.startMediaDupes({ sameBits: sameBits.value, relatedBits: relatedBits.value })
  } catch (e) {
    running.value = false
    err.value = String(e)
  }
}

async function loadCompare(g: DupGroup): Promise<void> {
  const next = { ...compare.value }
  for (const p of g.paths) next[p] = { thumb: await api.thumbnailPath(p), info: await api.mediaInfo(p) }
  compare.value = next
}

function sumWasted(k: string): string {
  const s = summary.value.find((x) => x.kind === k)
  return s ? `${s.groups.toLocaleString()} groups · ${bytes(s.wasted)}` : 'not run yet'
}

async function addToBasket(p: string): Promise<void> {
  await api.basketAddPaths([p])
  msg.value = 'Added to archive basket: ' + p
}

const PHASES: Record<DupProgress['phase'], string> = {
  grouping: 'Grouping files by size…',
  partial: 'Hashing the start and end of same-size files…',
  full: 'Hashing full contents of remaining candidates…',
  media: 'Fingerprinting photos and videos…',
  done: 'Done',
}
</script>

<template>
  <div class="toolbar">
    <button :class="{ primary: kind === 'exact' }" @click="(kind = 'exact'), (page = 0)">Exact copies <span class="muted">({{ sumWasted('exact') }})</span></button>
    <button :class="{ primary: kind === 'same-image' }" @click="(kind = 'same-image'), (page = 0)">Same photo/video <span class="muted">({{ sumWasted('same-image') }})</span></button>
    <button :class="{ primary: kind === 'related' }" @click="(kind = 'related'), (page = 0)">Related / edited <span class="muted">({{ sumWasted('related') }})</span></button>
  </div>
  <div class="page">
    <div class="card">
      <div style="display: flex; gap: 16px; flex-wrap: wrap; align-items: center">
        <div>
          <b>Exact duplicates</b>: files ≥
          <input v-model.number="minSizeMB" type="number" min="0" style="width: 60px" /> MB
          <label class="muted" title="Copies inside an installed program usually belong to it: deleting one can break the program"><input v-model="includePrograms" type="checkbox" /> include program &amp; game folders</label>
          <button :disabled="running" @click="startExact">Find</button>
        </div>
        <div>
          <b>Similar photos &amp; videos</b>: same ≤ <input v-model.number="sameBits" type="number" min="0" max="20" style="width: 50px" /> bits,
          related ≤ <input v-model.number="relatedBits" type="number" min="0" max="30" style="width: 50px" /> bits
          <button :disabled="running" @click="startMedia">Find</button>
        </div>
      </div>
      <div class="muted" style="margin-top: 6px">
        Files are opened read-only to compute fingerprints. Results are cached, so later runs only read new or changed
        files. Last-used dates are not affected. Windows folders are always skipped; program and game folders are skipped
        unless included, because their copies usually belong to the program. Hardlinks (one file with several names) are
        counted once.
      </div>
      <div v-if="running && progress">
        {{ PHASES[progress.phase] }} {{ progress.total ? `${progress.done.toLocaleString()} / ${progress.total.toLocaleString()}` : '' }}
        <div class="progress"><div :style="{ width: (progress.total ? (progress.done / progress.total) * 100 : 5) + '%' }"></div></div>
      </div>
      <div v-else-if="running">Starting…</div>
      <div v-if="err" class="warnbox">{{ err }}</div>
    </div>
    <div v-if="msg" class="note" @click="msg = ''">{{ msg }}</div>

    <div v-if="kind === 'related'" class="muted" style="margin-bottom: 8px">
      Related groups are likely edits of the same picture: colour or brightness changes, filters, small crops (up to
      roughly 10%) or overlays. Heavier crops are usually not detected. No copy is suggested: compare them and decide
      which edits to keep.
    </div>

    <div v-for="g in groups" :key="g.hash + g.paths[0]" class="card">
      <div style="display: flex; gap: 12px; align-items: center">
        <b>{{ g.paths.length }} copies</b>
        <span class="muted">{{ bytes(g.size) }} each</span>
        <span style="color: var(--warn)">{{ bytes(g.wasted) }} reclaimable</span>
        <button v-if="kind !== 'exact'" style="margin-left: auto" @click="loadCompare(g)">Compare side by side</button>
      </div>
      <div class="members" :class="{ grid: kind !== 'exact' && compare[g.paths[0]] }">
        <div v-for="(p, i) in g.paths" :key="p" class="member">
          <img v-if="compare[p]?.thumb" :src="compare[p].thumb!" />
          <div class="mpath">
            <span v-if="i === g.suggestedKeep && kind !== 'related'" class="chip" style="background: var(--good)" title="Suggestion only: higher resolution, better format, or original camera metadata">suggested keep</span>
            {{ p }}
          </div>
          <div v-if="compare[p]?.info" class="muted small">
            {{ compare[p].info!.width }}×{{ compare[p].info!.height }} · {{ compare[p].info!.format }}
            <span v-if="compare[p].info!.exif_camera"> · {{ compare[p].info!.exif_camera }}</span>
            <span v-if="compare[p].info!.exif_date"> · taken {{ date(compare[p].info!.exif_date as number) }}</span>
            <span v-if="compare[p].info!.duration"> · {{ Number(compare[p].info!.duration).toFixed(1) }} s</span>
            · {{ bytes(compare[p].info!.size as number) }}
          </div>
          <div class="btns">
            <button @click="api.revealPath(p)">Reveal</button>
            <button @click="api.copyText(p)">Copy path</button>
            <button @click="addToBasket(p)">Add to basket</button>
          </div>
        </div>
      </div>
    </div>
    <div v-if="!groups.length" class="muted">No groups found yet.</div>
    <div v-if="total > PAGE" class="btns">
      <button :disabled="page === 0" @click="page--">Previous</button>
      <span class="muted">page {{ page + 1 }} of {{ Math.ceil(total / PAGE) }}</span>
      <button :disabled="(page + 1) * PAGE >= total" @click="page++">Next</button>
    </div>
  </div>
</template>

<style scoped>
.member {
  padding: 6px 0;
  border-top: 1px solid var(--line);
}
.members.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}
.members.grid .member {
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 6px;
}
.member img {
  max-width: 100%;
  max-height: 200px;
  display: block;
  margin-bottom: 4px;
}
.mpath {
  font-family: Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
}
.btns {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}
.small {
  font-size: 11px;
}
</style>
