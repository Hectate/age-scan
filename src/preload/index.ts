// The only bridge between the renderer and the main process. Exposes a fixed list of IPC calls;
// the renderer never gets Node or filesystem access.
import { contextBridge, ipcRenderer } from 'electron'
import type {
  AnnotationStatus,
  BasketItem,
  Category,
  DupGroup,
  DupProgress,
  EntryDetails,
  Filter,
  ProgramInfo,
  RankSettings,
  ResolutionLedger,
  ScanInfo,
  ScanProgress,
  TreeRow,
} from '../shared/types'

const inv = <T>(ch: string, ...a: unknown[]): Promise<T> => ipcRenderer.invoke(ch, ...a) as Promise<T>
const on = <T>(ch: string, cb: (p: T) => void): (() => void) => {
  const l = (_e: unknown, p: T): void => cb(p)
  ipcRenderer.on(ch, l)
  return () => ipcRenderer.removeListener(ch, l)
}

export interface Summary {
  info: ScanInfo
  root: TreeRow
  categories: { category: Category; bytes: number; score: number }[]
  extensions: { ext: string; bytes: number; files: number }[]
  drives: { root: string; total: number; free: number }[]
  prefetch: boolean
  progress: { resolvedCount: number; resolvedBytes: number; freedBytes: number; pendingBytes: number }
}

export interface StageResult {
  linked: number
  skippedExisting: number
  otherVolume: number
  failed: number
  bytes: number
  manifestFile: string
}

const api = {
  appInfo: () => inv<{ dbFile: string; version: string }>('app:info'),
  drives: () => inv<{ root: string; total: number; free: number }[]>('drives:list'),
  scans: () => inv<ScanInfo[]>('scans:list'),
  currentScan: () => inv<ScanInfo | null>('scans:current'),
  openScan: (id: number) => inv<void>('scans:open', id),
  startScan: (root: string) => inv<boolean>('scans:start', root),
  cancelScan: () => inv<boolean>('scans:cancel'),
  pickScanFolder: () => inv<string | null>('scan:pickFolder'),
  onScanProgress: (cb: (p: ScanProgress) => void) => on('scan:progress', cb),
  onScanDone: (cb: (r: unknown) => void) => on('scan:done', cb),
  onScanError: (cb: (e: string) => void) => on('scan:error', cb),
  onIndexChanged: (cb: (id: number) => void) => on('index:changed', cb),

  getView: () => inv<{ settings: RankSettings; filter: Filter }>('view:get'),
  setView: (patch: { settings?: RankSettings; filter?: Filter }) => inv<boolean>('view:set', patch),
  summary: () => inv<Summary>('index:summary'),
  children: (id: number) => inv<{ rows: TreeRow[]; hiddenCount: number; hiddenSize: number }>('tree:children', id),
  topFiles: (limit: number) => inv<TreeRow[]>('tree:top', limit),
  pathToRoot: (id: number) => inv<number[]>('tree:pathToRoot', id),
  findPath: (p: string) => inv<number>('tree:find', p),
  details: (id: number) => inv<EntryDetails>('entry:details', id),
  reveal: (id: number) => inv<void>('entry:reveal', id),
  revealPath: (p: string) => inv<void>('path:reveal', p),
  copyPath: (id: number) => inv<void>('entry:copyPath', id),
  copyText: (p: string) => inv<void>('path:copy', p),
  annotate: (id: number, status: AnnotationStatus | null, note: string) =>
    inv<boolean>('entry:annotate', id, status, note),
  resolve: (id: number, on: boolean) => inv<boolean>('entry:resolve', id, on),
  forgetResolution: (p: string) => inv<boolean>('resolutions:forget', p),
  ledger: () => inv<ResolutionLedger>('resolutions:ledger'),
  thumbnail: (id: number) => inv<string | null>('entry:thumbnail', id),
  thumbnailPath: (p: string) => inv<string | null>('path:thumbnail', p),

  programs: () => inv<ProgramInfo[]>('programs:list'),
  openInstalledApps: () => inv<void>('system:openInstalledApps'),
  openStorageSettings: () => inv<void>('system:openStorageSettings'),

  startDupes: (minSize: number, includePrograms: boolean) => inv<boolean>('dupes:start', minSize, includePrograms),
  startMediaDupes: (o: { sameBits: number; relatedBits: number }) => inv<boolean>('dupes:startMedia', o),
  dupes: (kind: DupGroup['kind'], offset: number, limit: number) =>
    inv<{ total: number; groups: DupGroup[] }>('dupes:list', kind, offset, limit),
  dupSummary: () => inv<{ kind: string; groups: number; wasted: number }[]>('dupes:summary'),
  mediaInfo: (p: string) => inv<Record<string, unknown> | null>('media:info', p),
  onDupProgress: (cb: (p: DupProgress) => void) => on('dupes:progress', cb),
  onDupDone: (cb: () => void) => on('dupes:done', cb),
  onDupError: (cb: (e: string) => void) => on('dupes:error', cb),

  basketAdd: (ids: number[]) => inv<boolean>('basket:add', ids),
  basketAddPaths: (paths: string[]) => inv<void>('basket:addPaths', paths),
  basketAddMatching: (id: number) => inv<number>('basket:addMatching', id),
  basketList: () => inv<BasketItem[]>('basket:list'),
  basketForget: (paths: string[]) => inv<void>('basket:forget', paths),
  basketExportManifest: (hashes: boolean) => inv<{ file: string; files: number } | null>('basket:exportManifest', hashes),
  basketDefaultStaging: () => inv<string>('basket:defaultStaging'),
  basketPickFolder: () => inv<string | null>('basket:pickFolder'),
  basketBuildStaging: (root: string, hashes: boolean) => inv<StageResult>('basket:buildStaging', root, hashes),
  onBasketProgress: (cb: (p: { done: number; total: number }) => void) => on('basket:progress', cb),

  exportCsv: (rows: { path: string; size: number; score: number; lastUsed: number; category: string }[]) =>
    inv<string | null>('export:csv', rows),
  resetBaselines: () => inv<boolean>('settings:resetBaselines'),
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
