<script setup lang="ts">
import { ref, watch } from 'vue'
import { useApp } from '../stores/app'
import { CATEGORIES, DEFAULT_SETTINGS, type RankSettings } from '../../../shared/types'
import { CATEGORY_LABEL, CATEGORY_COLOR, bytes } from '../format'

const app = useApp()
const api = window.api
const s = ref<RankSettings>(JSON.parse(JSON.stringify(app.settings)))
const msg = ref('')
watch(
  () => app.settings,
  (v) => (s.value = JSON.parse(JSON.stringify(v))),
)

let timer: ReturnType<typeof setTimeout> | undefined
function apply(): void {
  clearTimeout(timer)
  timer = setTimeout(() => void app.applyView({ settings: JSON.parse(JSON.stringify(s.value)) }), 250)
}
function reset(): void {
  s.value = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
  apply()
}
async function resetBaselines(): Promise<void> {
  if (!confirm('Forget all first-seen access dates? The next scan will record current access dates as the new baseline.')) return
  await api.resetBaselines()
  msg.value = 'Baselines cleared. Rescan to record new ones.'
}
const curve = (days: number): number => 1 - Math.exp(-days / Math.max(1, s.value.tauDays))
</script>

<template>
  <div class="page" style="max-width: 820px">
    <h2>Ranking settings</h2>
    <div class="card">
      <b>How ranking works</b>
      <p class="muted">
        stale bytes = size × staleness × category weight. staleness = 1 − e^(−days idle / τ). Something used today scores
        0; something idle for τ days counts 63 % of its size, and 3τ days 95 %. Folders add up the stale bytes of
        everything inside them, and the tree sorts by that.
      </p>
      <label>
        τ (time constant): <b>{{ s.tauDays }} days</b>
        <input v-model.number="s.tauDays" type="range" min="14" max="1095" step="1" style="width: 300px" @input="apply" />
      </label>
      <div class="muted">
        idle 30 d → {{ (curve(30) * 100).toFixed(0) }} % · 180 d → {{ (curve(180) * 100).toFixed(0) }} % · 1 y →
        {{ (curve(365) * 100).toFixed(0) }} % · 3 y → {{ (curve(1095) * 100).toFixed(0) }} %
      </div>
    </div>

    <div class="card">
      <b>"Last used" date source</b>
      <div><label><input v-model="s.timeSource" type="radio" value="baseline" @change="apply" /> First-seen access date (recommended)</label></div>
      <div class="muted indent">
        Uses the access date recorded by the first scan that saw the file, and updates it only when the file is
        actually modified. Reviewing files during the cleanup (previews, opening in Photos, Explorer thumbnails,
        duplicate hashing) doesn't make them look recently used.
      </div>
      <div><label><input v-model="s.timeSource" type="radio" value="current" @change="apply" /> Current access date</label></div>
      <div><label><input v-model="s.timeSource" type="radio" value="mtime" @change="apply" /> Modified date only</label></div>
      <div class="muted indent">Use this if antivirus or backup software touches files and makes access dates meaningless.</div>
      <button style="margin-top: 8px" @click="resetBaselines">Reset first-seen dates…</button>
      <span v-if="msg" class="muted"> {{ msg }}</span>
    </div>

    <div class="card">
      <b>Category weights</b>
      <table class="list" style="margin-top: 6px">
        <thead><tr><th>Category</th><th>Weight</th><th class="num">Size on this scan</th><th class="num">Stale</th></tr></thead>
        <tbody>
          <tr v-for="c in CATEGORIES" :key="c">
            <td><span class="chip" :style="{ background: CATEGORY_COLOR[c] }">{{ CATEGORY_LABEL[c] }}</span></td>
            <td>
              <input v-model.number="s.weights[c]" type="range" min="0" max="1" step="0.05" style="width: 160px" @input="apply" />
              {{ s.weights[c].toFixed(2) }}
            </td>
            <td class="num">{{ bytes(app.summary?.categories.find((x) => x.category === c)?.bytes ?? 0) }}</td>
            <td class="num">{{ bytes(app.summary?.categories.find((x) => x.category === c)?.score ?? 0) }}</td>
          </tr>
        </tbody>
      </table>
      <button style="margin-top: 8px" @click="reset">Reset to defaults</button>
    </div>

    <div class="card">
      <b>Windows tools</b>
      <p class="muted">
        Windows-managed space (Windows Update leftovers, Windows.old, temporary files) should be cleaned with Windows'
        own tools, not by deleting files.
      </p>
      <button @click="api.openStorageSettings()">Open Storage settings</button>
      <button @click="api.openInstalledApps()">Open Installed apps</button>
    </div>
  </div>
</template>

<style scoped>
.indent {
  margin: 0 0 6px 22px;
}
label {
  cursor: pointer;
}
</style>
