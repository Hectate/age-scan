// In-memory index of one scan: compact typed arrays + on-demand names from SQLite.
// Computes ranking roll-ups for the current settings and filter.
import { type Db, entryId, ID_STRIDE } from '../db/db'
import { CAT_BY_INDEX, CAT_INDEX, tipsFor } from '../rank/categories'
import { staleness, lastUsedOf, DAY_MS } from '../rank/score'
import {
  CATEGORY_ACTION,
  FLAG,
  type AnnotationStatus,
  type Category,
  type EntryDetails,
  type Filter,
  type ProgramInfo,
  type Resolution,
  type ResolutionLedger,
  type RankSettings,
  type ScanInfo,
  type TreeRow,
  EMPTY_FILTER,
  DEFAULT_SETTINGS,
} from '../../shared/types'

const NCAT = CAT_BY_INDEX.length

function readArr<T>(db: Db, scanId: number, name: string, ctor: { new (b: ArrayBuffer): T }): T {
  const row = db.prepare('SELECT data FROM scan_arrays WHERE scan_id = ? AND name = ?').get(scanId, name) as
    | { data: Uint8Array }
    | undefined
  if (!row) throw new Error(`scan ${scanId} has no array ${name}; rescan needed`)
  // copy into an aligned buffer
  const buf = new ArrayBuffer(row.data.byteLength)
  new Uint8Array(buf).set(row.data)
  return new ctor(buf)
}

export function isFilterActive(f: Filter): boolean {
  return (
    f.exts.length > 0 ||
    f.categories.length > 0 ||
    f.minSize > 0 ||
    f.minIdleDays > 0 ||
    f.maxIdleDays > 0 ||
    f.name.trim() !== '' ||
    f.hideKept
  )
  // hideResolved is handled in ScanIndex.compute: it only filters when something is resolved
}

interface Rollup {
  lastUsed: Float64Array
  /** Σ size × lastUsed, for the byte-weighted typical last use */
  luBytes: Float64Array
  score: Float64Array
  size: Float64Array
  files: Float64Array
  matched: Uint8Array
  catBytes: Float64Array
}

export class ScanIndex {
  readonly n: number
  readonly parent: Int32Array
  readonly isDir: Uint8Array
  readonly size: Float64Array
  readonly mtime: Float64Array
  readonly atime: Float64Array
  readonly batime: Float64Array
  readonly cat: Uint8Array
  readonly flags: Uint8Array
  readonly ext: Uint16Array
  readonly firstChild: Int32Array
  readonly childCount: Int32Array
  readonly extNames: string[]
  readonly dirSlot: Int32Array
  readonly nDirs: number

  /** idx -> last run time from Prefetch (exe files only) */
  lastRun = new Map<number, number>()
  /** idx -> max lastRun of any exe beneath (dirs) */
  lastRunAgg = new Map<number, number>()
  annotations = new Map<number, { status: AnnotationStatus | null; note: string }>()
  /** idx of items marked resolved that exist in this scan */
  resolvedIdx = new Set<number>()

  settings: RankSettings = DEFAULT_SETTINGS
  filter: Filter = EMPTY_FILTER
  private nameMatches: Set<number> | null = null
  base!: Rollup
  view!: Rollup
  computedAt = 0

  constructor(
    private db: Db,
    readonly info: ScanInfo,
  ) {
    const id = info.id
    this.parent = readArr(db, id, 'parent', Int32Array)
    this.isDir = readArr(db, id, 'isDir', Uint8Array)
    this.size = readArr(db, id, 'size', Float64Array)
    this.mtime = readArr(db, id, 'mtime', Float64Array)
    this.atime = readArr(db, id, 'atime', Float64Array)
    this.batime = readArr(db, id, 'batime', Float64Array)
    this.cat = readArr(db, id, 'cat', Uint8Array)
    this.flags = readArr(db, id, 'flags', Uint8Array)
    this.ext = readArr(db, id, 'ext', Uint16Array)
    this.firstChild = readArr(db, id, 'firstChild', Int32Array)
    this.childCount = readArr(db, id, 'childCount', Int32Array)
    this.extNames = JSON.parse(new TextDecoder().decode(readArr(db, id, 'extNames', Uint8Array)))
    this.n = this.parent.length

    this.dirSlot = new Int32Array(this.n).fill(-1)
    let d = 0
    for (let i = 0; i < this.n; i++) if (this.isDir[i]) this.dirSlot[i] = d++
    this.nDirs = d

    this.loadPrefetch()
    this.loadAnnotations()
    this.loadResolutions()
  }

  static load(db: Db, scanId: number): ScanIndex {
    const r = db.prepare('SELECT * FROM scans WHERE id = ?').get(scanId) as Record<string, number | string> | undefined
    if (!r) throw new Error('no such scan ' + scanId)
    return new ScanIndex(db, scanRowToInfo(r))
  }

  // ---------- enrichment ----------

  private loadPrefetch(): void {
    const pf = this.db.prepare('SELECT exe, last_run FROM prefetch WHERE scan_id = ?').all(this.info.id) as {
      exe: string
      last_run: number
    }[]
    if (!pf.length) return
    const runs = new Map(pf.map((r) => [r.exe, r.last_run]))
    const exeExt = this.extNames.indexOf('exe')
    if (exeExt < 0) return
    const rows = this.db
      .prepare("SELECT idx, name FROM entries WHERE scan_id = ? AND ext = 'exe' AND is_dir = 0")
      .all(this.info.id) as { idx: number; name: string }[]
    for (const r of rows) {
      const t = runs.get(r.name.toLowerCase())
      if (!t) continue
      this.lastRun.set(r.idx, t)
      for (let p = this.parent[r.idx]; p >= 0; p = this.parent[p]) {
        if ((this.lastRunAgg.get(p) ?? 0) >= t) break
        this.lastRunAgg.set(p, t)
      }
    }
  }

  loadAnnotations(): void {
    this.annotations.clear()
    const rows = this.db.prepare('SELECT path, status, note FROM annotations').all() as {
      path: string
      status: AnnotationStatus | null
      note: string
    }[]
    for (const r of rows) {
      const idx = this.findByPath(r.path)
      if (idx >= 0) this.annotations.set(idx, { status: r.status, note: r.note })
    }
  }

  /** Map resolved paths onto this scan (called after every change to the resolutions table). */
  loadResolutions(): void {
    this.resolvedIdx.clear()
    const rows = this.db.prepare('SELECT path FROM resolutions').all() as { path: string }[]
    for (const r of rows) {
      const idx = this.findByPath(r.path)
      if (idx >= 0) this.resolvedIdx.add(idx)
    }
  }

/** Mark or unmark an item as resolved. Writes a database row only; the file is never touched. */
  setResolved(idx: number, on: boolean, now = Date.now()): void {
    const p = this.path(idx)
    if (on)
      this.db
        .prepare(
          'INSERT OR REPLACE INTO resolutions (path, display_path, resolved_at, size_at_resolve, files_at_resolve, cat) VALUES (?,?,?,?,?,?)',
        )
        .run(p.toLowerCase(), p, now, this.size[idx], this.isDir[idx] ? this.base.files[idx] : 1, CAT_INDEX[this.displayCategory(idx, this.base)])
    else this.db.prepare('DELETE FROM resolutions WHERE path = ?').run(p.toLowerCase())
    this.loadResolutions()
    this.compute(this.settings, this.filter)
  }

  /** Compare every resolution with this scan to see what actually happened. */
  ledger(): ResolutionLedger {
    const rows = this.db.prepare('SELECT * FROM resolutions ORDER BY resolved_at DESC').all() as {
      path: string
      display_path: string
      resolved_at: number
      size_at_resolve: number
      files_at_resolve: number
      cat: number
    }[]
    const scanTime = this.info.finishedAt ?? 0
    const rootLower = this.info.root.toLowerCase()
    const rootPrefix = rootLower.endsWith('\\') ? rootLower : rootLower + '\\'
    const paths = new Set(rows.map((r) => r.path))
    const isNested = (p: string): boolean => {
      for (let i = p.lastIndexOf('\\'); i > 2; i = p.lastIndexOf('\\', i - 1)) if (paths.has(p.slice(0, i))) return true
      return false
    }
    const items: Resolution[] = rows.map((r) => {
      const covered = r.path === rootLower || r.path.startsWith(rootPrefix)
      const idx = covered ? this.findByPath(r.path) : -1
      const currentSize = covered ? (idx >= 0 ? this.size[idx] : 0) : null
      let status: Resolution['status']
      if (!covered) status = 'unknown'
      else if (scanTime < r.resolved_at) status = 'pending'
      else if (idx < 0 || currentSize === 0) status = 'removed'
      else if (currentSize! < r.size_at_resolve) status = 'reduced'
      else status = 'kept'
      const freed = status === 'removed' || status === 'reduced' ? Math.max(0, r.size_at_resolve - (currentSize ?? 0)) : 0
      return {
        path: r.display_path,
        resolvedAt: r.resolved_at,
        sizeAtResolve: r.size_at_resolve,
        filesAtResolve: r.files_at_resolve,
        category: CAT_BY_INDEX[r.cat] ?? 'other',
        currentSize,
        status,
        freed,
        nested: isNested(r.path),
      }
    })
    const top = items.filter((i) => !i.nested)
    const history = (
      this.db
        .prepare(
          'SELECT id, root, finished_at, free_bytes, volume_bytes FROM scans WHERE finished_at IS NOT NULL AND free_bytes IS NOT NULL ORDER BY finished_at',
        )
        .all() as { id: number; root: string; finished_at: number; free_bytes: number; volume_bytes: number }[]
    ).map((h) => ({ scanId: h.id, root: h.root, finishedAt: h.finished_at, freeBytes: h.free_bytes, totalBytes: h.volume_bytes }))
    return {
      items,
      resolvedCount: items.length,
      resolvedBytes: top.reduce((a, i) => a + i.sizeAtResolve, 0),
      freedBytes: top.reduce((a, i) => a + i.freed, 0),
      pendingBytes: top.filter((i) => i.status === 'pending').reduce((a, i) => a + i.sizeAtResolve, 0),
      freeHistory: history,
    }
  }

  // ---------- names & paths ----------

  name(idx: number): string {
    const r = this.db.prepare('SELECT name FROM entries WHERE id = ?').get(entryId(this.info.id, idx)) as
      | { name: string }
      | undefined
    return r?.name ?? '?'
  }

  path(idx: number): string {
    const parts: string[] = []
    for (let i = idx; i >= 0; i = this.parent[i]) parts.push(this.name(i))
    parts.reverse()
    const root = parts.shift() ?? ''
    if (!parts.length) return root
    return (root.endsWith('\\') ? root : root + '\\') + parts.join('\\')
  }

  /** Resolve a full path (any case) to an idx in this scan, or -1. */
  findByPath(p: string): number {
    const root = this.info.root.toLowerCase()
    let rest = p.replace(/\//g, '\\').toLowerCase()
    while (rest.length > 3 && rest.endsWith('\\')) rest = rest.slice(0, -1)
    if (rest === root) return 0
    const prefix = root.endsWith('\\') ? root : root + '\\'
    if (!rest.startsWith(prefix)) return -1
    const parts = rest.slice(prefix.length).split('\\')
    const q = this.db.prepare('SELECT idx FROM entries WHERE id BETWEEN ? AND ? AND name = ? COLLATE NOCASE')
    let cur = 0
    for (const part of parts) {
      const fc = this.firstChild[cur]
      const cc = this.childCount[cur]
      if (!this.isDir[cur] || cc === 0) return -1
      const r = q.get(entryId(this.info.id, fc), entryId(this.info.id, fc + cc - 1), part) as { idx: number } | undefined
      if (!r) return -1
      cur = r.idx
    }
    return cur
  }

  // ---------- ranking ----------

  setNameMatches(name: string): void {
    const q = name.trim()
    if (!q) {
      this.nameMatches = null
      return
    }
    const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
    const rows = this.db
      .prepare("SELECT idx FROM entries WHERE scan_id = ? AND is_dir = 0 AND name LIKE ? ESCAPE '\\'")
      .all(this.info.id, like) as { idx: number }[]
    this.nameMatches = new Set(rows.map((r) => r.idx))
  }

  compute(settings: RankSettings, filter: Filter): void {
    if (filter.name !== this.filter.name || (filter.name && !this.nameMatches)) this.setNameMatches(filter.name)
    this.settings = settings
    this.filter = filter
    this.base = this.rollup(settings, null)
    const active = isFilterActive(filter) || (filter.hideResolved && this.resolvedIdx.size > 0)
    this.view = active ? this.rollup(settings, filter) : this.base
    this.computedAt = Date.now()
  }

  private rollup(s: RankSettings, f: Filter | null): Rollup {
    const n = this.n
    const now = Date.now()
    const lastUsed = new Float64Array(n)
    const luBytes = new Float64Array(n)
    const score = new Float64Array(n)
    const size = new Float64Array(n)
    const files = new Float64Array(n)
    const matched = new Uint8Array(n)
    const catBytes = new Float64Array(this.nDirs * NCAT)
    const weights = CAT_BY_INDEX.map((c) => s.weights[c] ?? 0)

    // filter preparation
    let kept: Uint8Array | null = null
    if (f?.hideKept) {
      kept = new Uint8Array(n)
      for (const [idx, a] of this.annotations) if (a.status === 'keep') kept[idx] = 1
      for (let i = 1; i < n; i++) if (kept[this.parent[i]]) kept[i] = 1
    }
    let resolved: Uint8Array | null = null
    if (f?.hideResolved && this.resolvedIdx.size) {
      resolved = new Uint8Array(n)
      for (const idx of this.resolvedIdx) resolved[idx] = 1
      for (let i = 1; i < n; i++) if (resolved[this.parent[i]]) resolved[i] = 1
    }
    const extSet = f && f.exts.length ? new Set(f.exts.map((e) => this.extNames.indexOf(e)).filter((x) => x >= 0)) : null
    const catSet = f && f.categories.length ? new Set(f.categories.map((c) => CAT_INDEX[c])) : null
    const minIdle = f && f.minIdleDays > 0 ? f.minIdleDays * DAY_MS : 0
    const maxIdle = f && f.maxIdleDays > 0 ? f.maxIdleDays * DAY_MS : 0
    const names = f && f.name.trim() ? this.nameMatches : null

    for (let i = n - 1; i >= 0; i--) {
      if (this.isDir[i]) {
        if (!files[i] || !lastUsed[i]) lastUsed[i] = Math.max(lastUsed[i], this.mtime[i])
        const run = this.lastRunAgg.get(i)
        if (run && run > lastUsed[i]) lastUsed[i] = run
      } else {
        let lu = lastUsedOf(s.timeSource, this.mtime[i], this.atime[i], this.batime[i])
        const run = this.lastRun.get(i)
        if (run && run > lu) lu = run
        lastUsed[i] = lu
        let ok = true
        if (f) {
          const c = this.cat[i]
          if (extSet && !extSet.has(this.ext[i])) ok = false
          else if (catSet && !catSet.has(c)) ok = false
          else if (this.size[i] < f.minSize) ok = false
          else if (minIdle && now - lu < minIdle) ok = false
          else if (maxIdle && now - lu > maxIdle) ok = false
          else if (names && !names.has(i)) ok = false
          else if (kept && kept[i]) ok = false
          else if (resolved && resolved[i]) ok = false
        }
        if (ok) {
          matched[i] = 1
          size[i] = this.size[i]
          luBytes[i] = this.size[i] * lu
          files[i] = 1
          score[i] = this.size[i] * staleness((now - lu) / DAY_MS, s.tauDays) * weights[this.cat[i]]
        }
      }
      const p = this.parent[i]
      if (p < 0) continue
      if (files[i] > 0) {
        size[p] += size[i]
        luBytes[p] += luBytes[i]
        files[p] += files[i]
        score[p] += score[i]
        if (lastUsed[i] > lastUsed[p]) lastUsed[p] = lastUsed[i]
        const ps = this.dirSlot[p] * NCAT
        if (this.isDir[i]) {
          const cs = this.dirSlot[i] * NCAT
          for (let k = 0; k < NCAT; k++) catBytes[ps + k] += catBytes[cs + k]
        } else catBytes[ps + this.cat[i]] += size[i]
      }
    }
    return { lastUsed, luBytes, score, size, files, matched, catBytes }
  }

  /** Display category: the directory's own, or for 'other' folders the dominant one by bytes. */
  displayCategory(idx: number, r: Rollup = this.view): Category {
    const own = CAT_BY_INDEX[this.cat[idx]]
    if (!this.isDir[idx] || own !== 'other') return own
    const s = this.dirSlot[idx] * NCAT
    let best = 0
    let bestV = 0
    for (let k = 0; k < NCAT; k++)
      if (r.catBytes[s + k] > bestV) {
        bestV = r.catBytes[s + k]
        best = k
      }
    // only call it dominant if it is more than half of the folder
    return bestV > r.size[idx] * 0.5 ? CAT_BY_INDEX[best] : 'other'
  }

  isVisible(idx: number): boolean {
    if (this.view === this.base) return true
    return this.isDir[idx] ? this.view.files[idx] > 0 : this.view.matched[idx] === 1
  }

  row(idx: number, name: string): TreeRow {
    const v = this.view
    const category = this.displayCategory(idx)
    const filtered = this.view !== this.base
    return {
      id: idx,
      parentId: this.parent[idx],
      name,
      isDir: this.isDir[idx] === 1,
      size: this.size[idx],
      matchSize: v.size[idx],
      matchFiles: v.files[idx],
      score: v.score[idx],
      lastUsed: v.lastUsed[idx],
      typicalLastUsed: v.size[idx] > 0 ? v.luBytes[idx] / v.size[idx] : v.lastUsed[idx],
      category,
      action: CATEGORY_ACTION[category],
      hasChildren: this.isDir[idx] === 1 && this.childCount[idx] > 0 && (!filtered || v.files[idx] > 0),
      flags: this.flags[idx],
      annotation: this.annotations.get(idx)?.status ?? null,
      resolved: this.resolvedIdx.has(idx),
    }
  }

  rootRow(): TreeRow {
    return this.row(0, this.info.root)
  }

  children(idx: number, limit = 2000): { rows: TreeRow[]; hiddenCount: number; hiddenSize: number } {
    const fc = this.firstChild[idx]
    const cc = this.childCount[idx]
    if (!this.isDir[idx] || cc === 0) return { rows: [], hiddenCount: 0, hiddenSize: 0 }
    const ids: number[] = []
    for (let i = fc; i < fc + cc; i++) if (this.isVisible(i)) ids.push(i)
    const v = this.view
    ids.sort((a, b) => v.score[b] - v.score[a] || v.size[b] - v.size[a] || this.size[b] - this.size[a])
    const shown = ids.slice(0, limit)
    let hiddenSize = 0
    for (let k = limit; k < ids.length; k++) hiddenSize += v.size[ids[k]]
    const names = new Map<number, string>()
    const rows = this.db
      .prepare('SELECT idx, name FROM entries WHERE id BETWEEN ? AND ?')
      .all(entryId(this.info.id, fc), entryId(this.info.id, fc + cc - 1)) as { idx: number; name: string }[]
    for (const r of rows) names.set(r.idx, r.name)
    return {
      rows: shown.map((i) => this.row(i, names.get(i) ?? '?')),
      hiddenCount: ids.length - shown.length,
      hiddenSize,
    }
  }

  /** Highest-scoring individual files under the current filter. */
  topFiles(limit = 500): TreeRow[] {
    const v = this.view
    const heap: number[] = [] // min-heap of idx by score
    const sc = v.score
    const up = (k: number): void => {
      while (k > 0) {
        const p = (k - 1) >> 1
        if (sc[heap[p]] <= sc[heap[k]]) break
        ;[heap[p], heap[k]] = [heap[k], heap[p]]
        k = p
      }
    }
    const down = (k: number): void => {
      for (;;) {
        const l = 2 * k + 1
        const r = l + 1
        let m = k
        if (l < heap.length && sc[heap[l]] < sc[heap[m]]) m = l
        if (r < heap.length && sc[heap[r]] < sc[heap[m]]) m = r
        if (m === k) break
        ;[heap[m], heap[k]] = [heap[k], heap[m]]
        k = m
      }
    }
    for (let i = 0; i < this.n; i++) {
      if (this.isDir[i] || !v.matched[i] || sc[i] <= 0) continue
      if (heap.length < limit) {
        heap.push(i)
        up(heap.length - 1)
      } else if (sc[i] > sc[heap[0]]) {
        heap[0] = i
        down(0)
      }
    }
    heap.sort((a, b) => sc[b] - sc[a])
    return heap.map((i) => this.row(i, this.path(i)))
  }

  /** Extensions by total bytes, for the filter UI. */
  extensionSummary(limit = 200): { ext: string; bytes: number; files: number }[] {
    const bytes = new Float64Array(this.extNames.length)
    const count = new Float64Array(this.extNames.length)
    for (let i = 0; i < this.n; i++) {
      if (this.isDir[i]) continue
      bytes[this.ext[i]] += this.size[i]
      count[this.ext[i]]++
    }
    return this.extNames
      .map((ext, k) => ({ ext, bytes: bytes[k], files: count[k] }))
      .filter((e) => e.ext && e.files > 0)
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, limit)
  }

  categorySummary(): { category: Category; bytes: number; score: number }[] {
    const bytes = new Float64Array(NCAT)
    const score = new Float64Array(NCAT)
    for (let i = 0; i < this.n; i++) {
      if (this.isDir[i]) continue
      bytes[this.cat[i]] += this.base.size[i]
      score[this.cat[i]] += this.base.score[i]
    }
    return CAT_BY_INDEX.map((category, k) => ({ category, bytes: bytes[k], score: score[k] })).sort(
      (a, b) => b.bytes - a.bytes,
    )
  }

  /** idx of the program install folder containing idx, if any */
  programFor(idx: number): ProgramInfo | null {
    const progs = this.programs()
    const byIdx = new Map(progs.filter((p) => p.entryId !== null).map((p) => [p.entryId!, p]))
    for (let i = idx; i >= 0; i = this.parent[i]) {
      const p = byIdx.get(i)
      if (p) return p
    }
    return null
  }

  private programCache: ProgramInfo[] | null = null
  private programCacheAt = 0

  programs(): ProgramInfo[] {
    if (this.programCache && this.programCacheAt === this.computedAt) return this.programCache
    const rows = this.db.prepare('SELECT * FROM programs WHERE scan_id = ? ORDER BY name').all(this.info.id) as {
      id: number
      name: string
      publisher: string
      version: string
      install_location: string
      install_date: number | null
      estimated_size: number
    }[]
    const out: ProgramInfo[] = rows.map((r) => {
      const idx = r.install_location ? this.findByPath(r.install_location) : -1
      const ok = idx > 0 && this.isDir[idx] === 1
      return {
        id: r.id,
        name: r.name,
        publisher: r.publisher,
        version: r.version,
        installLocation: r.install_location,
        installDate: r.install_date,
        estimatedSize: r.estimated_size,
        measuredSize: ok ? this.size[idx] : 0,
        lastRun: ok ? (this.lastRunAgg.get(idx) ?? null) : null,
        // byte-weighted: a launcher touching one file must not make a 100 GB game look fresh
        lastUsed: ok && this.base.size[idx] > 0 ? this.base.luBytes[idx] / this.base.size[idx] : 0,
        score: ok
          ? this.base.score[idx]
          : r.estimated_size *
            staleness((Date.now() - (r.install_date ?? Date.now())) / DAY_MS, this.settings.tauDays) *
            (this.settings.weights.program ?? 1),
        entryId: ok ? idx : null,
      }
    })
    this.programCache = out
    this.programCacheAt = this.computedAt
    return out
  }

  details(idx: number): EntryDetails {
    const row = this.db.prepare('SELECT ctime, attrs FROM entries WHERE id = ?').get(entryId(this.info.id, idx)) as {
      ctime: number
      attrs: number
    }
    const path = this.path(idx)
    const category = this.displayCategory(idx)
    const dups = this.db
      .prepare(
        `SELECT m2.path FROM dup_members m1 JOIN dup_members m2 ON m1.group_id = m2.group_id
         WHERE m1.path = ? COLLATE NOCASE AND m2.path <> m1.path COLLATE NOCASE`,
      )
      .all(path) as { path: string }[]
    const a = this.annotations.get(idx)
    const tips = tipsFor(path.toLowerCase())
    if (this.flags[idx] & FLAG.DENIED) tips.push('Access was denied when scanning this folder. Restart as administrator to include it.')
    if (this.flags[idx] & FLAG.PLACEHOLDER) tips.push('Cloud placeholder (online-only): uses no local disk space.')
    if (this.flags[idx] & FLAG.REPARSE) tips.push('Junction or symbolic link: not followed, so its target is counted elsewhere.')
    return {
      id: idx,
      path,
      isDir: this.isDir[idx] === 1,
      size: this.size[idx],
      fileCount: this.base.files[idx],
      mtime: this.mtime[idx],
      atime: this.atime[idx],
      baselineAtime: this.batime[idx],
      ctime: row?.ctime ?? 0,
      lastUsed: this.base.lastUsed[idx],
      typicalLastUsed: this.base.size[idx] > 0 ? this.base.luBytes[idx] / this.base.size[idx] : this.base.lastUsed[idx],
      attrs: row?.attrs ?? 0,
      flags: this.flags[idx],
      category,
      action: CATEGORY_ACTION[category],
      score: this.base.score[idx],
      annotation: a?.status ?? null,
      note: a?.note ?? '',
      resolution: this.resolvedIdx.has(idx) ? (this.ledger().items.find((r) => r.path.toLowerCase() === path.toLowerCase()) ?? null) : null,
      program: this.programFor(idx),
      duplicates: dups.map((d) => d.path),
      tips,
    }
  }

  /** All file idx beneath idx (inclusive when idx is a file). */
  *filesUnder(idx: number): Generator<number> {
    if (!this.isDir[idx]) {
      yield idx
      return
    }
    const stack = [idx]
    while (stack.length) {
      const d = stack.pop()!
      const fc = this.firstChild[d]
      for (let i = fc; i < fc + this.childCount[d]; i++) {
        if (this.isDir[i]) stack.push(i)
        else yield i
      }
    }
  }
}

export function scanRowToInfo(r: Record<string, number | string | null>): ScanInfo {
  return {
    id: r.id as number,
    root: r.root as string,
    startedAt: r.started_at as number,
    finishedAt: (r.finished_at as number) ?? null,
    fileCount: (r.file_count as number) ?? 0,
    dirCount: (r.dir_count as number) ?? 0,
    totalBytes: (r.total_bytes as number) ?? 0,
    deniedCount: (r.denied_count as number) ?? 0,
  }
}

export { ID_STRIDE }
