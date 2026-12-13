<script setup lang="ts">
import type { TreeRow } from '../../../shared/types'
import { bytes, age, CATEGORY_LABEL, CATEGORY_COLOR, ACTION_LABEL } from '../format'
import { FLAG } from '../../../shared/types'

defineProps<{
  row: TreeRow
  depth: number
  expanded?: boolean
  selected: boolean
  maxScore: number
  filtered: boolean
  showTwisty?: boolean
}>()
defineEmits<{ toggle: []; select: [] }>()
</script>

<template>
  <div class="grid-row" :class="{ sel: selected, kept: row.annotation === 'keep' || row.resolved }" @click="$emit('select')" @dblclick="row.isDir && $emit('toggle')">
    <div class="name" :style="{ paddingLeft: depth * 16 + 'px' }" :title="row.name">
      <span v-if="showTwisty !== false" class="twisty" @click.stop="$emit('toggle')">{{ row.hasChildren ? (expanded ? '▾' : '▸') : '' }}</span>
      <span class="icon">{{ row.isDir ? '📁' : '📄' }}</span>
      <span>{{ row.name }}</span>
      <span v-if="row.flags & FLAG.DENIED" class="muted" title="Access denied while scanning">🔒</span>
      <span v-if="row.flags & FLAG.REPARSE" class="muted" title="Junction / link (not followed)">↪</span>
      <span v-if="row.resolved" class="resolved" title="Marked resolved">✔ resolved</span>
      <span v-if="row.annotation === 'keep'" class="muted" title="Marked keep">✔ keep</span>
      <span v-else-if="row.annotation === 'reviewed'" class="muted" title="Marked reviewed">◉</span>
    </div>
    <div class="num" :title="filtered ? `matching ${bytes(row.matchSize)} of ${bytes(row.size)}` : ''">
      {{ bytes(filtered ? row.matchSize : row.size) }}
    </div>
    <div class="num" style="color: var(--warn)">{{ bytes(row.score) }}</div>
    <div class="bar"><div :style="{ width: Math.min(100, (row.score / (maxScore || 1)) * 100) + '%' }"></div></div>
    <div
      class="num"
      :title="row.isDir ? `Most bytes last used ~${new Date(row.typicalLastUsed).toLocaleDateString()}; newest use inside: ${new Date(row.lastUsed).toLocaleString()}` : new Date(row.lastUsed).toLocaleString()"
    >
      {{ age(row.isDir ? row.typicalLastUsed : row.lastUsed) }}
    </div>
    <div><span class="chip" :style="{ background: CATEGORY_COLOR[row.category] }">{{ CATEGORY_LABEL[row.category] }}</span></div>
    <div class="action" :class="row.action">{{ ACTION_LABEL[row.action] }}</div>
  </div>
</template>
