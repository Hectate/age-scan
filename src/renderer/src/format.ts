import type { Category, SuggestedAction } from '../../shared/types'

export function bytes(n: number): string {
  if (!n) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000
    i++
  }
  return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i]
}

export function age(t: number, now = Date.now()): string {
  if (!t) return '—'
  const d = (now - t) / 86400000
  if (d < 1) return 'today'
  if (d < 45) return Math.round(d) + ' d'
  if (d < 365) return Math.round(d / 30.4) + ' mo'
  return (d / 365).toFixed(1) + ' y'
}

export function ago(t: number | null | undefined): string {
  if (!t) return '—'
  const a = age(t)
  return a === 'today' ? a : a + ' ago'
}

export function date(t: number | null | undefined): string {
  if (!t) return '—'
  return new Date(t).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export const CATEGORY_LABEL: Record<Category, string> = {
  other: 'Other',
  system: 'Windows',
  cache: 'Cache / temp',
  dev: 'Dev artifacts',
  program: 'Program',
  game: 'Game',
  download: 'Download / installer',
  media: 'Media',
  document: 'Document',
}

export const ACTION_LABEL: Record<SuggestedAction, string> = {
  uninstall: 'Uninstall',
  delete: 'Delete',
  archive: 'Archive',
  keep: 'Keep',
  review: 'Review',
  'windows-tool': 'Windows tool',
}

export const CATEGORY_COLOR: Record<Category, string> = {
  other: '#8a8f98',
  system: '#5b6170',
  cache: '#e5a33b',
  dev: '#c678dd',
  program: '#4f9cf0',
  game: '#3fbf8f',
  download: '#e06c75',
  media: '#56c2d6',
  document: '#b5c25a',
}
