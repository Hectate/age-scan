// Exact duplicate detection: size -> partial xxh3 (first+last 64 KB) -> full BLAKE3.
// Files are opened READ-ONLY ('r'). Every read is logged in self_reads; ranking uses the
// first-seen (baseline) access time, so these reads don't make files look recently used.
import fs from 'node:fs'
import { createXXHash3, createBLAKE3 } from 'hash-wasm'
import { type Db, tx } from '../db/db'
import { CAT_INDEX } from '../rank/categories'
import { FLAG, type DupProgress } from '../../shared/types'

const PARTIAL = 64 * 1024
const CHUNK = 1024 * 1024

export interface DupOptions {
  minSize?: number
  /** include installed programs and games (default false: their copies belong to the program) */
  includePrograms?: boolean
  onProgress?: (p: DupProgress) => void
  now?: () => number
}

interface Cand {
  path: string
  size: number
  mtime: number
}

/** Latest finished scan per root. */
export function latestScans(db: Db): { id: number; root: string }[] {
  return db
    .prepare(
      `SELECT id, root FROM scans s WHERE finished_at IS NOT NULL
       AND id = (SELECT MAX(id) FROM scans s2 WHERE s2.root = s.root AND s2.finished_at IS NOT NULL)`,
    )
    .all() as { id: number; root: string }[]
}

/** Builds full paths from (scan, idx) with a cache of directory paths. */
export class PathResolver {
  private dirCache = new Map<number, string>()
  private q
  constructor(
    db: Db,
    private scanId: number,
    private parent: Int32Array,
  ) {
    this.q = db.prepare('SELECT name FROM entries WHERE id = ?')
  }
  private nameOf(idx: number): string {
    const r = this.q.get(this.scanId * 4294967296 + idx) as { name: string } | undefined
    return r?.name ?? '?'
  }
  dirPath(idx: number): string {
    const c = this.dirCache.get(idx)
    if (c !== undefined) return c
    const p = this.parent[idx]
    const name = this.nameOf(idx)
    let out: string
    if (p < 0) out = name
    else {
      const pp = this.dirPath(p)
      out = (pp.endsWith('\\') ? pp : pp + '\\') + name
    }
    this.dirCache.set(idx, out)
    return out
  }
  filePath(idx: number, name: string): string {
    const pp = this.dirPath(this.parent[idx])
    return (pp.endsWith('\\') ? pp : pp + '\\') + name
  }
}

export function loadParent(db: Db, scanId: number): Int32Array {
  const row = db.prepare("SELECT data FROM scan_arrays WHERE scan_id = ? AND name = 'parent'").get(scanId) as {
    data: Uint8Array
  }
  const buf = new ArrayBuffer(row.data.byteLength)
  new Uint8Array(buf).set(row.data)
  return new Int32Array(buf)
}

/** Keep one path per physical file (hardlinks share dev + inode). stat reads metadata only. */
export function uniqueFiles(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of paths) {
    let key = p.toLowerCase()
    try {
      const st = fs.statSync(p, { bigint: true })
      if (st.ino !== 0n) key = st.dev + ':' + st.ino
    } catch {
      continue // gone since the scan
    }
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

/** Higher is a better copy to keep. Only a suggestion shown in the UI. */
export function keepScore(path: string): number {
  const p = path.toLowerCase()
  let s = 0
  if (/\\(pictures|photos|videos|music|documents)\\/.test(p)) s += 3
  if (/\\(downloads|temp|tmp|cache|\$recycle\.bin)\\/.test(p)) s -= 3
  if (/( \(\d+\)|[ _-]copy( \d+)?|^copy of )\.?[^\\]*$/.test(p.slice(p.lastIndexOf('\\') + 1))) s -= 2
  s -= p.split('\\').length * 0.01 // slight preference for shallower paths
  return s
}

export async function findDuplicates(db: Db, opts: DupOptions = {}): Promise<number> {
  const now = opts.now ?? Date.now
  const minSize = opts.minSize ?? 1024 * 1024
  const skipCats = opts.includePrograms
    ? [CAT_INDEX.system]
    : [CAT_INDEX.system, CAT_INDEX.program, CAT_INDEX.game]
  const report = (p: DupProgress): void => opts.onProgress?.(p)

  // 1. group candidate files by size across the latest scan of every root
  report({ phase: 'grouping', done: 0, total: 0 })
  const bySize = new Map<number, { scanId: number; idx: number; name: string; mtime: number }[]>()
  for (const s of latestScans(db)) {
    const rows = db
      .prepare(
        `SELECT idx, name, size, mtime FROM entries
         WHERE scan_id = ? AND is_dir = 0 AND size >= ? AND (flags & ?) = 0 AND cat NOT IN (${skipCats.join(',')})`,
      )
      .all(s.id, minSize, FLAG.PLACEHOLDER | FLAG.REPARSE) as {
      idx: number
      name: string
      size: number
      mtime: number
    }[]
    for (const r of rows) {
      let g = bySize.get(r.size)
      if (!g) bySize.set(r.size, (g = []))
      g.push({ scanId: s.id, idx: r.idx, name: r.name, mtime: r.mtime })
    }
  }
  const resolvers = new Map<number, PathResolver>()
  const resolver = (scanId: number): PathResolver => {
    let r = resolvers.get(scanId)
    if (!r) resolvers.set(scanId, (r = new PathResolver(db, scanId, loadParent(db, scanId))))
    return r
  }
  const sizeGroups: Cand[][] = []
  for (const [size, g] of bySize) {
    if (g.length < 2) continue
    sizeGroups.push(g.map((c) => ({ path: resolver(c.scanId).filePath(c.idx, c.name), size, mtime: c.mtime })))
  }
  bySize.clear()

  const getHash = db.prepare('SELECT size, mtime, partial, full FROM hashes WHERE path = ?')
  const putHash = db.prepare(
    'INSERT OR REPLACE INTO hashes (path, size, mtime, partial, full, hashed_at) VALUES (?,?,?,?,?,?)',
  )
  const logRead = db.prepare('INSERT INTO self_reads (path, read_at, reason) VALUES (?,?,?)')
  const cached = (c: Cand): { partial: string | null; full: string | null } | null => {
    const h = getHash.get(c.path.toLowerCase()) as
      | { size: number; mtime: number; partial: string | null; full: string | null }
      | undefined
    return h && h.size === c.size && h.mtime === c.mtime ? h : null
  }

  const xxh = await createXXHash3()
  const blake = await createBLAKE3()
  const buf = Buffer.allocUnsafe(CHUNK)

  const partialHash = (c: Cand): string | null => {
    const hit = cached(c)
    if (hit?.partial) return hit.partial
    let fd: number | undefined
    try {
      fd = fs.openSync(c.path, 'r')
      xxh.init()
      const n1 = fs.readSync(fd, buf, 0, Math.min(PARTIAL, c.size), 0)
      xxh.update(buf.subarray(0, n1))
      if (c.size > PARTIAL) {
        const off = Math.max(PARTIAL, c.size - PARTIAL)
        const n2 = fs.readSync(fd, buf, 0, c.size - off, off)
        xxh.update(buf.subarray(0, n2))
      }
      const h = xxh.digest('hex')
      const t = now()
      logRead.run(c.path, t, 'hash-partial')
      putHash.run(c.path.toLowerCase(), c.size, c.mtime, h, hit?.full ?? null, t)
      return h
    } catch {
      return null
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  const fullHash = (c: Cand, partial: string): string | null => {
    const hit = cached(c)
    if (hit?.full) return hit.full
    let fd: number | undefined
    try {
      fd = fs.openSync(c.path, 'r')
      blake.init()
      let pos = 0
      for (;;) {
        const n = fs.readSync(fd, buf, 0, CHUNK, pos)
        if (n <= 0) break
        blake.update(buf.subarray(0, n))
        pos += n
      }
      const h = blake.digest('hex')
      const t = now()
      logRead.run(c.path, t, 'hash-full')
      putHash.run(c.path.toLowerCase(), c.size, c.mtime, partial, h, t)
      return h
    } catch {
      return null
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  // 2. partial hashes
  const partialTotal = sizeGroups.reduce((a, g) => a + g.length, 0)
  let done = 0
  const partialGroups: { cands: Cand[]; partial: string }[] = []
  for (const g of sizeGroups) {
    const byP = new Map<string, Cand[]>()
    for (const c of g) {
      const h = partialHash(c)
      if (++done % 200 === 0) report({ phase: 'partial', done, total: partialTotal })
      if (!h) continue
      let l = byP.get(h)
      if (!l) byP.set(h, (l = []))
      l.push(c)
    }
    for (const [partial, cands] of byP) if (cands.length > 1) partialGroups.push({ cands, partial })
    // let the event loop breathe (progress messages)
    if (done % 2000 === 0) await new Promise((r) => setImmediate(r))
  }

  // 3. full hashes (files <= 128 KB are fully covered by the partial hash)
  const fullTotal = partialGroups.reduce((a, g) => a + g.cands.length, 0)
  done = 0
  const groups: { hash: string; size: number; paths: string[] }[] = []
  for (const { cands, partial } of partialGroups) {
    const size = cands[0].size
    if (size <= 2 * PARTIAL) {
      groups.push({ hash: 'xxh3:' + partial, size, paths: cands.map((c) => c.path) })
      done += cands.length
      continue
    }
    const byF = new Map<string, string[]>()
    for (const c of cands) {
      const h = fullHash(c, partial)
      done++
      report({ phase: 'full', done, total: fullTotal })
      if (!h) continue
      let l = byF.get(h)
      if (!l) byF.set(h, (l = []))
      l.push(c.path)
    }
    for (const [hash, paths] of byF) if (paths.length > 1) groups.push({ hash: 'blake3:' + hash, size, paths })
    await new Promise((r) => setImmediate(r))
  }

  // 4. hardlinks: several names for the same file take no extra space, so count each file once
  for (const g of groups) g.paths = uniqueFiles(g.paths)
  const real = groups.filter((g) => g.paths.length > 1)

  // 5. store
  tx(db, () => {
    db.exec("DELETE FROM dup_members WHERE group_id IN (SELECT id FROM dup_groups WHERE kind = 'exact')")
    db.exec("DELETE FROM dup_groups WHERE kind = 'exact'")
    const insG = db.prepare(
      "INSERT INTO dup_groups (kind, hash, size, wasted, suggested_keep) VALUES ('exact', ?, ?, ?, ?)",
    )
    const insM = db.prepare('INSERT INTO dup_members (group_id, ord, path) VALUES (?,?,?)')
    for (const g of real) {
      let best = 0
      g.paths.forEach((p, i) => {
        if (keepScore(p) > keepScore(g.paths[best])) best = i
      })
      const gid = Number(insG.run(g.hash, g.size, g.size * (g.paths.length - 1), best).lastInsertRowid)
      g.paths.forEach((p, i) => insM.run(gid, i, p))
    }
  })
  report({ phase: 'done', done: real.length, total: real.length })
  return real.length
}
