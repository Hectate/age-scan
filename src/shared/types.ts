// Types shared between main, preload and renderer. No runtime imports here.

export const CATEGORIES = [
  'other',
  'system',
  'cache',
  'dev',
  'program',
  'game',
  'download',
  'media',
  'document',
] as const
export type Category = (typeof CATEGORIES)[number]

export type SuggestedAction = 'uninstall' | 'delete' | 'archive' | 'keep' | 'review' | 'windows-tool'

export const CATEGORY_ACTION: Record<Category, SuggestedAction> = {
  other: 'review',
  system: 'windows-tool',
  cache: 'delete',
  dev: 'delete',
  program: 'uninstall',
  game: 'uninstall',
  download: 'delete',
  media: 'archive',
  document: 'archive',
}

/** Weights are in [0, 1] so stale bytes never exceed the real size. */
export const DEFAULT_WEIGHTS: Record<Category, number> = {
  other: 0.7,
  system: 0,
  cache: 1.0,
  dev: 1.0,
  program: 0.9,
  game: 0.9,
  download: 0.9,
  media: 0.4,
  document: 0.3,
}

export interface RankSettings {
  /** staleness time constant in days */
  tauDays: number
  weights: Record<Category, number>
  /** 'baseline' = first-seen atime (default), 'current' = live atime, 'mtime' = ignore atime */
  timeSource: 'baseline' | 'current' | 'mtime'
}

export const DEFAULT_SETTINGS: RankSettings = {
  tauDays: 180,
  weights: { ...DEFAULT_WEIGHTS },
  timeSource: 'baseline',
}

export interface Filter {
  /** lowercase extensions without dot; empty = all */
  exts: string[]
  categories: Category[]
  minSize: number
  /** files whose lastUsed is at least this many days ago (0 = no limit) */
  minIdleDays: number
  /** files whose lastUsed is at most this many days ago (0 = no limit) */
  maxIdleDays: number
  /** case-insensitive substring of file name */
  name: string
  hideKept: boolean
}

export const EMPTY_FILTER: Filter = {
  exts: [],
  categories: [],
  minSize: 0,
  minIdleDays: 0,
  maxIdleDays: 0,
  name: '',
  hideKept: false,
}

export interface ScanInfo {
  id: number
  root: string
  startedAt: number
  finishedAt: number | null
  fileCount: number
  dirCount: number
  totalBytes: number
  deniedCount: number
}

export interface ScanProgress {
  scanId: number
  files: number
  dirs: number
  bytes: number
  currentPath: string
  elapsedMs: number
  done: boolean
  error?: string
}

export type AnnotationStatus = 'keep' | 'reviewed'

export interface TreeRow {
  id: number
  parentId: number
  name: string
  isDir: boolean
  /** raw size (bytes), unfiltered */
  size: number
  /** size of matching files under this node (equals size when no filter) */
  matchSize: number
  matchFiles: number
  /** size × staleness × weight, summed over matching files */
  score: number
  /** newest use of anything inside (folders) or the file's own last use */
  lastUsed: number
  /** byte-weighted average last use: when "most of the bytes" were last used */
  typicalLastUsed: number
  category: Category
  action: SuggestedAction
  hasChildren: boolean
  flags: number
  annotation: AnnotationStatus | null
}

export interface EntryDetails {
  id: number
  path: string
  isDir: boolean
  size: number
  fileCount: number
  mtime: number
  atime: number
  baselineAtime: number
  ctime: number
  lastUsed: number
  typicalLastUsed: number
  attrs: number
  flags: number
  category: Category
  action: SuggestedAction
  score: number
  annotation: AnnotationStatus | null
  note: string
  program: ProgramInfo | null
  duplicates: string[]
  tips: string[]
}

export interface ProgramInfo {
  id: number
  name: string
  publisher: string
  version: string
  installLocation: string
  installDate: number | null
  estimatedSize: number
  measuredSize: number
  lastRun: number | null
  lastUsed: number
  score: number
  entryId: number | null
}

export interface DupGroup {
  hash: string
  size: number
  wasted: number
  paths: string[]
  suggestedKeep: number
  kind: 'exact' | 'same-image' | 'related'
}

export interface DupProgress {
  phase: 'grouping' | 'partial' | 'full' | 'media' | 'done'
  done: number
  total: number
  error?: string
}

export interface BasketItem {
  path: string
  addedAt: number
  size: number
  files: number
}

/** entry flag bits (stored in entries.flags) */
export const FLAG = {
  DENIED: 1, // directory could not be listed
  REPARSE: 2, // reparse point (junction/symlink), not followed
  PLACEHOLDER: 4, // cloud placeholder, never opened
  HIDDEN: 8,
  SYSTEM: 16,
} as const
