// Synchronous scan core: walks a directory tree with FindFirstFileExW and writes the result into the DB.
// Used by the worker thread (app) and the CLI. Never opens or modifies files.
import fs from 'node:fs'
import { listDir, ATTR, PLACEHOLDER_MASK } from './win32'
import { type Db, entryId, tx } from '../db/db'
import { categorizeDir, categorizeFile, extOf, CAT_INDEX, CAT_BY_INDEX } from '../rank/categories'
import { hash53 } from '../rank/score'
import { FLAG, type ScanProgress } from '../../shared/types'
import { readInstalledPrograms, readPrefetch, normalizeDir, type RegProgram } from '../enrich/programs'

type TA = Int32Array | Uint8Array | Uint16Array | Uint32Array | Float64Array
type TACtor<T extends TA> = { new (n: number): T }

class Grow<T extends TA> {
  arr: T
  constructor(
    private ctor: TACtor<T>,
    cap = 1 << 16,
  ) {
    this.arr = new ctor(cap)
  }
  ensure(n: number): void {
    if (n <= this.arr.length) return
    let cap = this.arr.length
    while (cap < n) cap *= 2
    const next = new this.ctor(cap)
    next.set(this.arr as never)
    this.arr = next
  }
  slice(n: number): T {
    return this.arr.slice(0, n) as T
  }
}

export const ARRAY_NAMES = [
  'parent',
  'isDir',
  'size',
  'mtime',
  'atime',
  'batime',
  'cat',
  'flags',
  'ext',
  'firstChild',
  'childCount',
] as const

export interface ScanOptions {
  root: string
  onProgress?: (p: ScanProgress) => void
  /** read registry Uninstall keys (default true) */
  programs?: boolean
  /** read Prefetch last-run times (default true; silently skipped when not admin) */
  prefetch?: boolean
  now?: () => number
}

export interface ScanResult {
  scanId: number
  entries: number
  files: number
  dirs: number
  bytes: number
  denied: number
  elapsedMs: number
}

export function normalizeRoot(root: string): string {
  let r = root.replace(/\//g, '\\')
  if (/^[a-z]:$/i.test(r)) r += '\\'
  if (r.length > 3 && r.endsWith('\\')) r = r.slice(0, -1)
  if (/^[a-z]:\\/.test(r)) r = r[0].toUpperCase() + r.slice(1)
  return r
}

/** depth of a path below its drive root: "C:\\" -> 0, "C:\\a" -> 1 */
function depthOf(path: string): number {
  const rest = path.slice(3)
  return rest ? rest.split('\\').length : 0
}

export function runScan(db: Db, opts: ScanOptions): ScanResult {
  const now = opts.now ?? Date.now
  const root = normalizeRoot(opts.root)
  const t0 = now()

  const scanId = Number(
    db.prepare('INSERT INTO scans (root, started_at) VALUES (?, ?)').run(root, t0).lastInsertRowid,
  )

  // --- enrichment needed during categorization ---
  let programs: RegProgram[] = []
  if (opts.programs !== false) {
    try {
      programs = readInstalledPrograms()
    } catch {
      programs = []
    }
  }
  const programDirs = new Set(programs.filter((p) => p.installLocation).map((p) => p.installLocation.toLowerCase()))

  const parent = new Grow(Int32Array)
  const isDir = new Grow(Uint8Array)
  const size = new Grow(Float64Array)
  const mtime = new Grow(Float64Array)
  const atime = new Grow(Float64Array)
  const batime = new Grow(Float64Array)
  const cat = new Grow(Uint8Array)
  const flags = new Grow(Uint8Array)
  const ext = new Grow(Uint16Array)
  const firstChild = new Grow(Int32Array)
  const childCount = new Grow(Int32Array)
  const all = [parent, isDir, size, mtime, atime, batime, cat, flags, ext, firstChild, childCount]

  const extIds = new Map<string, number>([['', 0]])
  const extNames: string[] = ['']

  const insEntry = db.prepare(
    'INSERT INTO entries (id, scan_id, idx, parent, name, is_dir, size, mtime, atime, batime, ctime, attrs, ext, cat, flags) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  )
  const getBase = db.prepare('SELECT atime, mtime, size FROM baselines WHERE path_hash = ?')
  const putBase = db.prepare('INSERT OR REPLACE INTO baselines (path_hash, atime, mtime, size) VALUES (?,?,?,?)')

  let n = 0
  let files = 0
  let dirs = 0
  let bytes = 0
  let denied = 0

  const add = (): number => {
    const i = n++
    for (const g of all) g.ensure(n)
    return i
  }

  // root entry
  const rootIdx = add()
  const rootDepth = depthOf(root)
  const rootLower = root.toLowerCase()
  const rootCat =
    rootDepth === 0
      ? 'other'
      : categorizeDir({
          pathLower: rootLower,
          nameLower: rootLower.slice(rootLower.lastIndexOf('\\') + 1),
          depth: rootDepth,
          parent: 'other',
          programDirs,
        })
  parent.arr[rootIdx] = -1
  isDir.arr[rootIdx] = 1
  cat.arr[rootIdx] = CAT_INDEX[rootCat]
  insEntry.run(entryId(scanId, rootIdx), scanId, rootIdx, -1, root, 1, 0, 0, 0, 0, 0, ATTR.DIRECTORY, '', CAT_INDEX[rootCat], 0)
  dirs++

  interface Frame {
    idx: number
    path: string
    depth: number
  }
  const stack: Frame[] = [{ idx: rootIdx, path: root, depth: rootDepth }]

  let lastProgress = 0
  const progress = (currentPath: string, done: boolean): void => {
    opts.onProgress?.({
      scanId,
      files,
      dirs,
      bytes,
      currentPath,
      elapsedMs: now() - t0,
      done,
    })
  }

  const BATCH = 20000
  let inBatch = 0
  db.exec('BEGIN')
  try {
    while (stack.length) {
      const f = stack.pop()!
      const res = listDir(f.path)
      if (!res.ok) {
        flags.arr[f.idx] |= FLAG.DENIED
        denied++
        continue
      }
      const list = res.entries
      firstChild.arr[f.idx] = n
      childCount.arr[f.idx] = list.length
      const parentCat = CAT_BY_INDEX[cat.arr[f.idx]]
      const sep = f.path.endsWith('\\') ? '' : '\\'
      const childDepth = f.depth + 1
      const childDirs: Frame[] = []

      for (const e of list) {
        const i = add()
        const nameLower = e.name.toLowerCase()
        const path = f.path + sep + e.name
        const pathLower = path.toLowerCase()
        const dir = (e.attrs & ATTR.DIRECTORY) !== 0
        let fl = 0
        if (e.attrs & ATTR.REPARSE_POINT) fl |= FLAG.REPARSE
        if (e.attrs & PLACEHOLDER_MASK) fl |= FLAG.PLACEHOLDER
        if (e.attrs & ATTR.HIDDEN) fl |= FLAG.HIDDEN
        if (e.attrs & ATTR.SYSTEM) fl |= FLAG.SYSTEM

        parent.arr[i] = f.idx
        mtime.arr[i] = e.mtime
        atime.arr[i] = e.atime
        flags.arr[i] = fl
        let c: string
        let x = ''
        let ba = e.atime
        if (dir) {
          isDir.arr[i] = 1
          c = categorizeDir({ pathLower, nameLower, depth: childDepth, parent: parentCat, programDirs })
          dirs++
          if (!(fl & FLAG.REPARSE)) childDirs.push({ idx: i, path, depth: childDepth })
        } else {
          x = extOf(nameLower)
          c = categorizeFile(nameLower, x, parentCat, childDepth)
          // placeholders and reparse files don't occupy local disk space
          const counted = fl & (FLAG.PLACEHOLDER | FLAG.REPARSE) ? 0 : e.size
          size.arr[i] = counted
          files++
          bytes += counted
          // baseline atime: first-seen value survives until the file is really changed
          const h = hash53(pathLower)
          const b = getBase.get(h) as { atime: number; mtime: number; size: number } | undefined
          if (b && b.mtime === e.mtime && b.size === e.size) ba = b.atime
          else putBase.run(h, e.atime, e.mtime, e.size)
        }
        batime.arr[i] = ba
        const ci = CAT_INDEX[c as keyof typeof CAT_INDEX]
        cat.arr[i] = ci
        let xi = extIds.get(x)
        if (xi === undefined) {
          xi = extNames.length
          if (xi < 65535) {
            extIds.set(x, xi)
            extNames.push(x)
          } else xi = 0
        }
        ext.arr[i] = xi
        insEntry.run(
          entryId(scanId, i),
          scanId,
          i,
          f.idx,
          e.name,
          dir ? 1 : 0,
          e.size,
          e.mtime,
          e.atime,
          ba,
          e.ctime,
          e.attrs,
          x,
          ci,
          fl,
        )
        if (++inBatch >= BATCH) {
          db.exec('COMMIT')
          db.exec('BEGIN')
          inBatch = 0
        }
      }
      // push in reverse so the first child directory is listed first
      for (let k = childDirs.length - 1; k >= 0; k--) stack.push(childDirs[k])

      const t = now()
      if (t - lastProgress > 250) {
        lastProgress = t
        progress(f.path, false)
      }
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    db.prepare('UPDATE scans SET error = ? WHERE id = ?').run(String(e), scanId)
    throw e
  }

  // roll up directory sizes (children always have a larger idx than their parent)
  for (let i = n - 1; i > 0; i--) {
    const p = parent.arr[i]
    if (p >= 0) size.arr[p] += size.arr[i]
  }

  // prefetch last-run times
  const pf = opts.prefetch === false ? null : readPrefetch()

  tx(db, () => {
    const putArr = db.prepare('INSERT OR REPLACE INTO scan_arrays (scan_id, name, data) VALUES (?, ?, ?)')
    const arrays: Record<string, TA> = {
      parent: parent.slice(n),
      isDir: isDir.slice(n),
      size: size.slice(n),
      mtime: mtime.slice(n),
      atime: atime.slice(n),
      batime: batime.slice(n),
      cat: cat.slice(n),
      flags: flags.slice(n),
      ext: ext.slice(n),
      firstChild: firstChild.slice(n),
      childCount: childCount.slice(n),
    }
    for (const [name, a] of Object.entries(arrays)) {
      putArr.run(scanId, name, new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    }
    putArr.run(scanId, 'extNames', new TextEncoder().encode(JSON.stringify(extNames)))

    const insProg = db.prepare(
      'INSERT INTO programs (scan_id, name, publisher, version, install_location, install_date, estimated_size) VALUES (?,?,?,?,?,?,?)',
    )
    for (const p of programs)
      insProg.run(scanId, p.name, p.publisher, p.version, p.installLocation, p.installDate, p.estimatedSize)

    if (pf) {
      const insPf = db.prepare('INSERT OR REPLACE INTO prefetch (scan_id, exe, last_run) VALUES (?,?,?)')
      for (const [exe, t] of pf) insPf.run(scanId, exe, t)
    }

    // drive free space at the end of the scan, for the Progress history
    let free: number | null = null
    let vol: number | null = null
    try {
      const st = fs.statfsSync(root.slice(0, 3))
      free = st.bavail * st.bsize
      vol = st.blocks * st.bsize
    } catch {
      /* not a drive-letter root */
    }
    db.prepare(
      'UPDATE scans SET finished_at = ?, entry_count = ?, file_count = ?, dir_count = ?, total_bytes = ?, denied_count = ?, free_bytes = ?, volume_bytes = ? WHERE id = ?',
    ).run(now(), n, files, dirs, bytes, denied, free, vol, scanId)
  })

  pruneOldScans(db, root, scanId)
  const elapsedMs = now() - t0
  progress(root, true)
  return { scanId, entries: n, files, dirs, bytes, denied, elapsedMs }
}

/** Drop cached rows of older scans of the same root (database rows only, never files). */
export function pruneOldScans(db: Db, root: string, keepId: number): void {
  const old = db.prepare('SELECT id FROM scans WHERE root = ? AND id <> ?').all(root, keepId) as { id: number }[]
  for (const { id } of old) {
    tx(db, () => {
      for (const t of ['entries', 'scan_arrays', 'programs', 'prefetch']) db.prepare('DELETE FROM ' + t + ' WHERE scan_id = ?').run(id)
      // the scans row itself is kept (it is tiny) so the free-space history survives
    })
  }
}

export { normalizeDir }
