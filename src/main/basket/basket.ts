// Archive basket: collects paths the user wants to archive, exports a manifest, and builds a
// staging folder of HARDLINKS for a torrent client to seed.
// SAFETY: creating a hardlink adds a second name for the same data. Nothing is moved, copied over,
// overwritten or deleted. Existing files at the destination are never replaced (fs.linkSync fails
// with EEXIST and the file is skipped).
import fs from 'node:fs'
import path from 'node:path'
import { createBLAKE3 } from 'hash-wasm'
import { type Db, tx } from '../db/db'
import { listDir, ATTR, PLACEHOLDER_MASK } from '../scanner/win32'
import type { BasketItem } from '../../shared/types'

export function basketAdd(db: Db, paths: string[]): void {
  const ins = db.prepare('INSERT OR IGNORE INTO basket (path, added_at) VALUES (?, ?)')
  const t = Date.now()
  tx(db, () => {
    for (const p of paths) ins.run(p, t)
  })
}

/** Removes paths from the basket list (database rows only). */
export function basketForget(db: Db, paths: string[]): void {
  const del = db.prepare('DELETE FROM basket WHERE path = ?')
  tx(db, () => {
    for (const p of paths) del.run(p)
  })
}

export function basketPaths(db: Db): { path: string; addedAt: number }[] {
  return (db.prepare('SELECT path, added_at FROM basket ORDER BY path').all() as { path: string; added_at: number }[]).map(
    (r) => ({ path: r.path, addedAt: r.added_at }),
  )
}

export interface StageFile {
  path: string
  size: number
  mtime: number
}

/** Walk a basket entry (file or folder) and list the files it contains right now. */
export function expandPath(p: string): StageFile[] {
  const out: StageFile[] = []
  const parent = path.dirname(p)
  const base = path.basename(p)
  const self = listDir(parent)
  const me = self.ok ? self.entries.find((e) => e.name.toLowerCase() === base.toLowerCase()) : undefined
  if (!me) return out
  if (!(me.attrs & ATTR.DIRECTORY)) {
    if (!(me.attrs & (PLACEHOLDER_MASK | ATTR.REPARSE_POINT))) out.push({ path: p, size: me.size, mtime: me.mtime })
    return out
  }
  const stack = [p]
  while (stack.length) {
    const d = stack.pop()!
    const r = listDir(d)
    if (!r.ok) continue
    for (const e of r.entries) {
      if (e.attrs & ATTR.REPARSE_POINT) continue
      const full = d + '\\' + e.name
      if (e.attrs & ATTR.DIRECTORY) stack.push(full)
      else if (!(e.attrs & PLACEHOLDER_MASK)) out.push({ path: full, size: e.size, mtime: e.mtime })
    }
  }
  return out
}

export function basketItems(db: Db): BasketItem[] {
  return basketPaths(db).map(({ path: p, addedAt }) => {
    const files = expandPath(p)
    return { path: p, addedAt, size: files.reduce((a, f) => a + f.size, 0), files: files.length }
  })
}

/** Mirror path under the staging root: C:\Users\x\a.jpg -> <root>\C\Users\x\a.jpg */
export function stagedPath(stagingRoot: string, src: string): string {
  const m = /^([a-z]):\\(.*)$/i.exec(src)
  if (!m) throw new Error('only drive-letter paths can be staged: ' + src)
  return path.join(stagingRoot, m[1].toUpperCase(), m[2])
}

export function sameVolume(a: string, b: string): boolean {
  return a.slice(0, 2).toLowerCase() === b.slice(0, 2).toLowerCase()
}

async function hashFile(db: Db, f: StageFile): Promise<string> {
  const hit = db.prepare('SELECT size, mtime, full FROM hashes WHERE path = ?').get(f.path.toLowerCase()) as
    | { size: number; mtime: number; full: string | null }
    | undefined
  if (hit?.full && hit.size === f.size && hit.mtime === f.mtime) return hit.full
  const b = await createBLAKE3()
  b.init()
  const buf = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(f.path, 'r')
  try {
    let pos = 0
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos)
      if (n <= 0) break
      b.update(buf.subarray(0, n))
      pos += n
    }
  } finally {
    fs.closeSync(fd)
  }
  const h = b.digest('hex')
  const t = Date.now()
  db.prepare('INSERT INTO self_reads (path, read_at, reason) VALUES (?,?,?)').run(f.path, t, 'manifest-hash')
  db.prepare(
    `INSERT INTO hashes (path, size, mtime, partial, full, hashed_at) VALUES (?,?,?,NULL,?,?)
     ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, full=excluded.full, hashed_at=excluded.hashed_at`,
  ).run(f.path.toLowerCase(), f.size, f.mtime, h, t)
  return h
}

export interface ManifestRow {
  path: string
  size: number
  mtime: string
  blake3: string
  staged: string
}

function csvCell(s: string | number): string {
  const v = String(s)
  return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
}

export function manifestCsv(rows: ManifestRow[]): string {
  const head = 'path,size,mtime,blake3,staged'
  return [head, ...rows.map((r) => [r.path, r.size, r.mtime, r.blake3, r.staged].map(csvCell).join(','))].join('\r\n') + '\r\n'
}

export interface StageResult {
  linked: number
  skippedExisting: number
  otherVolume: number
  failed: number
  bytes: number
  manifestFile: string
}

/**
 * Build the staging folder. Writes: directories under stagingRoot, hardlinks, manifest.csv and README.txt.
 * Never deletes, renames or overwrites anything.
 */
export async function buildStaging(
  db: Db,
  stagingRoot: string,
  opts: { hashes: boolean; onProgress?: (done: number, total: number) => void },
): Promise<StageResult> {
  const files = basketPaths(db).flatMap((b) => expandPath(b.path))
  const res: StageResult = { linked: 0, skippedExisting: 0, otherVolume: 0, failed: 0, bytes: 0, manifestFile: '' }
  const rows: ManifestRow[] = []
  fs.mkdirSync(stagingRoot, { recursive: true })
  let done = 0
  for (const f of files) {
    let staged = ''
    if (!sameVolume(f.path, stagingRoot)) {
      res.otherVolume++
      staged = 'not staged: other drive'
    } else {
      const dest = stagedPath(stagingRoot, f.path)
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.linkSync(f.path, dest)
        res.linked++
        res.bytes += f.size
        staged = dest
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          res.skippedExisting++
          staged = dest + ' (already existed, left untouched)'
        } else {
          res.failed++
          staged = 'failed: ' + (e as Error).message
        }
      }
    }
    let h = ''
    if (opts.hashes) {
      try {
        h = await hashFile(db, f)
      } catch {
        h = ''
      }
    }
    rows.push({ path: f.path, size: f.size, mtime: new Date(f.mtime).toISOString(), blake3: h, staged })
    opts.onProgress?.(++done, files.length)
  }
  res.manifestFile = path.join(stagingRoot, 'manifest.csv')
  fs.writeFileSync(res.manifestFile, manifestCsv(rows), { flag: 'wx' })
  fs.writeFileSync(
    path.join(stagingRoot, 'README.txt'),
    [
      'This folder was built by age-scan.',
      '',
      'Every file here is a HARDLINK: a second name for the same data as the original file.',
      'It uses no extra disk space. Editing a file here also changes the original.',
      '',
      'To free the space after the transfer, delete BOTH the original files and this folder yourself.',
      'Deleting only one of the two frees nothing.',
      '',
      'manifest.csv lists every original path, its size, and (if requested) a BLAKE3 hash for verification.',
      '',
    ].join('\r\n'),
    { flag: 'wx' },
  )
  return res
}

export async function exportManifest(db: Db, file: string, hashes: boolean): Promise<number> {
  const files = basketPaths(db).flatMap((b) => expandPath(b.path))
  const rows: ManifestRow[] = []
  for (const f of files) {
    let h = ''
    if (hashes) {
      try {
        h = await hashFile(db, f)
      } catch {
        h = ''
      }
    }
    rows.push({ path: f.path, size: f.size, mtime: new Date(f.mtime).toISOString(), blake3: h, staged: '' })
  }
  fs.writeFileSync(file, manifestCsv(rows))
  return rows.length
}
