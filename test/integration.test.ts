// End-to-end tests on a real fixture folder (created in the OS temp dir; tests may write files,
// the application code may not).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, type Db } from '../src/main/db/db'
import { runScan } from '../src/main/scanner/scan'
import { ScanIndex } from '../src/main/index/scanIndex'
import { findDuplicates } from '../src/main/dupes/dupes'
import { basketAdd, buildStaging, expandPath } from '../src/main/basket/basket'
import { DEFAULT_SETTINGS, EMPTY_FILTER, FLAG } from '../src/shared/types'

const DAY = 86_400_000
let root: string
let db: Db

function write(rel: string, content: Buffer | string, ageDays = 0): string {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  if (ageDays) {
    const t = new Date(Date.now() - ageDays * DAY)
    fs.utimesSync(p, t, t)
  }
  return p
}
const bytes = (n: number, seed: number): Buffer => {
  const b = Buffer.alloc(n)
  let s = seed
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    b[i] = s & 0xff
  }
  return b
}
const scanOpts = { programs: false, prefetch: false }

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'age-scan-fixture-'))
  const big = bytes(300_000, 1)
  write('Pictures\\holiday\\a.jpg', big, 900)
  write('Downloads\\a (1).jpg', big, 900) // exact duplicate
  write('Pictures\\b.jpg', bytes(300_000, 2), 900) // same size, different content
  write('Downloads\\small1.bin', bytes(20_000, 3), 10)
  write('Downloads\\small2.bin', bytes(20_000, 3), 10) // small duplicate (covered by partial hash)
  write('Downloads\\setup.exe', bytes(50_000, 4), 2000)
  // a hardlink is the same file under a second name: never a duplicate
  fs.linkSync(path.join(root, 'Downloads', 'setup.exe'), path.join(root, 'setup-link.exe'))
  write('code\\proj\\node_modules\\lib\\index.js', bytes(80_000, 5), 400)
  write('code\\proj\\src\\main.ts', 'console.log(1)\n', 1)
  write('fresh.txt', 'new', 0)
  fs.mkdirSync(path.join(root, 'empty'))
  // junction loop back to the root: must not be followed
  fs.symlinkSync(root, path.join(root, 'loop'), 'junction')
  db = openDb(':memory:')
})

afterAll(() => {
  db?.close()
  // test cleanup only (the app itself never removes files)
  fs.rmSync(root, { recursive: true, force: true })
})

describe('scanner + index', () => {
  let ix: ScanIndex

  it('scans the fixture with exact counts and sizes', () => {
    const r = runScan(db, { root, ...scanOpts })
    expect(r.files).toBe(10)
    // the hardlink is listed twice by the filesystem (like Explorer does)
    expect(r.bytes).toBe(300_000 * 3 + 20_000 * 2 + 50_000 * 2 + 80_000 + 15 + 3)
    expect(r.denied).toBe(0)
    ix = ScanIndex.load(db, r.scanId)
    ix.compute(DEFAULT_SETTINGS, EMPTY_FILTER)
    expect(ix.size[0]).toBe(r.bytes)
  })

  it('does not follow junctions', () => {
    const loop = ix.findByPath(path.join(root, 'loop'))
    expect(loop).toBeGreaterThan(0)
    expect(ix.flags[loop] & FLAG.REPARSE).toBeTruthy()
    expect(ix.childCount[loop]).toBe(0)
  })

  it('resolves paths both ways', () => {
    const p = path.join(root, 'Pictures', 'holiday', 'a.jpg')
    const i = ix.findByPath(p.toUpperCase())
    expect(i).toBeGreaterThan(0)
    expect(ix.path(i).toLowerCase()).toBe(p.toLowerCase())
  })

  it('categorizes and ranks: old big things first, fresh things score 0', () => {
    const kids = ix.children(0).rows
    const names = kids.map((k) => k.name)
    // Pictures (600 KB, 900 days old) must outrank code (mostly node_modules, 400 days)
    expect(names.indexOf('Pictures')).toBeLessThan(names.indexOf('fresh.txt'))
    const fresh = kids.find((k) => k.name === 'fresh.txt')!
    expect(fresh.score).toBeLessThan(1)
    const nm = ix.findByPath(path.join(root, 'code', 'proj', 'node_modules'))
    expect(ix.displayCategory(nm)).toBe('dev')
    const pics = kids.find((k) => k.name === 'Pictures')!
    expect(pics.category).toBe('media')
    expect(pics.action).toBe('archive')
  })

  it('filters by extension and rolls up only matching bytes', () => {
    ix.compute(DEFAULT_SETTINGS, { ...EMPTY_FILTER, exts: ['jpg'] })
    expect(ix.view.size[0]).toBe(900_000)
    expect(ix.view.files[0]).toBe(3)
    const kids = ix.children(0).rows.map((k) => k.name)
    expect(kids).not.toContain('code')
    ix.compute(DEFAULT_SETTINGS, { ...EMPTY_FILTER, minIdleDays: 100, name: 'setup' })
    expect(ix.view.files[0]).toBe(2) // setup.exe and its hardlink setup-link.exe
    ix.compute(DEFAULT_SETTINGS, EMPTY_FILTER)
  })

  it('lists top files by stale bytes', () => {
    const top = ix.topFiles(3)
    expect(top).toHaveLength(3)
    expect(top[0].score).toBeGreaterThanOrEqual(top[1].score)
    expect(top[0].name).toMatch(/\.jpg$/i)
  })
})

describe('first-seen access time', () => {
  it('survives reads, updates on real modification', () => {
    const p = path.join(root, 'Pictures', 'b.jpg')
    const s1 = runScan(db, { root, ...scanOpts })
    const ix1 = ScanIndex.load(db, s1.scanId)
    const i1 = ix1.findByPath(p)
    const firstSeen = ix1.batime[i1]

    // simulate the file being opened (atime bumped, content and mtime unchanged)
    const st = fs.statSync(p)
    fs.utimesSync(p, new Date(), st.mtime)
    const s2 = runScan(db, { root, ...scanOpts })
    const ix2 = ScanIndex.load(db, s2.scanId)
    const i2 = ix2.findByPath(p)
    expect(ix2.atime[i2]).toBeGreaterThan(firstSeen + 1000)
    expect(ix2.batime[i2]).toBe(firstSeen)
    ix2.compute(DEFAULT_SETTINGS, EMPTY_FILTER)
    expect(Date.now() - ix2.base.lastUsed[i2]).toBeGreaterThan(800 * DAY) // still looks old
    ix2.compute({ ...DEFAULT_SETTINGS, timeSource: 'current' }, EMPTY_FILTER)
    expect(Date.now() - ix2.base.lastUsed[i2]).toBeLessThan(DAY)

    // a real edit (new mtime) resets the baseline
    fs.utimesSync(p, new Date(), new Date())
    const s3 = runScan(db, { root, ...scanOpts })
    const ix3 = ScanIndex.load(db, s3.scanId)
    expect(ix3.batime[ix3.findByPath(p)]).toBeGreaterThan(firstSeen + 1000)

    // older scans of the same root were pruned (database rows only); their scans row stays for history
    const n = (
      db
        .prepare("SELECT COUNT(*) c FROM scans s WHERE root = ? AND EXISTS (SELECT 1 FROM scan_arrays a WHERE a.scan_id = s.id)")
        .get(ix3.info.root) as { c: number }
    ).c
    expect(n).toBe(1)
  })
})

describe('exact duplicates', () => {
  it('finds byte-identical files and nothing else, and logs its reads', async () => {
    const before = fs.statSync(path.join(root, 'Pictures', 'holiday', 'a.jpg'))
    const groups = await findDuplicates(db, { minSize: 1 })
    expect(groups).toBe(2)
    const rows = db
      .prepare('SELECT g.size, m.path FROM dup_groups g JOIN dup_members m ON m.group_id = g.id WHERE g.kind = ? ORDER BY g.size, m.ord')
      .all('exact') as { size: number; path: string }[]
    const bySize = (n: number): string[] => rows.filter((r) => r.size === n).map((r) => path.basename(r.path).toLowerCase()).sort()
    expect(bySize(20_000)).toEqual(['small1.bin', 'small2.bin'])
    expect(bySize(50_000)).toEqual([]) // setup.exe + its hardlink
    expect(bySize(300_000)).toEqual(['a (1).jpg', 'a.jpg'])
    // suggested keep is the copy in Pictures, not "a (1).jpg" in Downloads
    const g = db.prepare("SELECT id, suggested_keep FROM dup_groups WHERE kind='exact' AND size = 300000").get() as { id: number; suggested_keep: number }
    const keep = db.prepare('SELECT path FROM dup_members WHERE group_id = ? AND ord = ?').get(g.id, g.suggested_keep) as { path: string }
    expect(keep.path).toMatch(/Pictures/)
    const reads = (db.prepare('SELECT COUNT(*) c FROM self_reads').get() as { c: number }).c
    expect(reads).toBeGreaterThan(0)
    // files are untouched
    const after = fs.statSync(path.join(root, 'Pictures', 'holiday', 'a.jpg'))
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.size).toBe(before.size)
  })
})

describe('archive basket staging', () => {
  it('creates hardlinks, never moves or overwrites originals', async () => {
    const pics = path.join(root, 'Pictures')
    basketAdd(db, [pics])
    expect(expandPath(pics)).toHaveLength(2)
    const staging = path.join(root, 'staging')
    const res = await buildStaging(db, staging, { hashes: true })
    expect(res.linked).toBe(2)
    expect(res.failed).toBe(0)
    const orig = path.join(pics, 'holiday', 'a.jpg')
    const m = /^([a-z]):\\(.*)$/i.exec(orig)!
    const linked = path.join(staging, m[1].toUpperCase(), m[2])
    expect(fs.existsSync(orig)).toBe(true)
    expect(fs.statSync(orig).nlink).toBe(2)
    expect(fs.readFileSync(linked).equals(fs.readFileSync(orig))).toBe(true)
    const manifest = fs.readFileSync(res.manifestFile, 'utf8')
    expect(manifest.split('\r\n')[0]).toBe('path,size,mtime,blake3,staged')
    expect(manifest).toMatch(/[0-9a-f]{64}/)
    expect(fs.existsSync(path.join(staging, 'README.txt'))).toBe(true)

    // running into an existing folder refuses to overwrite the manifest and skips existing links
    await expect(buildStaging(db, staging, { hashes: false })).rejects.toThrow()
    expect(fs.statSync(orig).nlink).toBe(2)
  })
})

describe('resolved items', () => {
  it('leave the ranking at once, then a rescan shows what was freed', async () => {
    const s1 = runScan(db, { root, ...scanOpts })
    const ix = ScanIndex.load(db, s1.scanId)
    ix.compute(DEFAULT_SETTINGS, EMPTY_FILTER)
    const code = ix.findByPath(path.join(root, 'code'))
    const mainTs = ix.findByPath(path.join(root, 'code', 'proj', 'src', 'main.ts'))
    const bjpg = ix.findByPath(path.join(root, 'Pictures', 'b.jpg'))
    const codeSize = ix.size[code]
    const total = ix.size[0]
    expect(codeSize).toBeGreaterThan(80_000)

    await new Promise((r) => setTimeout(r, 5)) // resolved strictly after the scan finished
    ix.setResolved(code, true)
    ix.setResolved(mainTs, true) // nested inside code: must not be counted twice
    ix.setResolved(bjpg, true) // will be kept

    // hidden from the ranking right away (hideResolved is on by default)
    expect(ix.view.size[0]).toBe(total - codeSize - 300_000)
    expect(ix.children(0).rows.map((r) => r.name)).not.toContain('code')
    expect(ix.details(bjpg).resolution?.status).toBe('pending')

    let l = ix.ledger()
    expect(l.resolvedCount).toBe(3)
    expect(l.resolvedBytes).toBe(codeSize + 300_000)
    expect(l.pendingBytes).toBe(codeSize + 300_000)
    expect(l.freedBytes).toBe(0)
    expect(l.items.find((i) => i.path.endsWith('main.ts'))!.nested).toBe(true)

    // the user deletes the folder outside the app (the test does it here), then rescans
    fs.rmSync(path.join(root, 'code'), { recursive: true, force: true })
    const s2 = runScan(db, { root, ...scanOpts })
    const ix2 = ScanIndex.load(db, s2.scanId)
    ix2.compute(DEFAULT_SETTINGS, EMPTY_FILTER)
    l = ix2.ledger()
    const byName = (n: string) => l.items.find((i) => i.path.toLowerCase().endsWith(n))!
    expect(byName('\\code').status).toBe('removed')
    expect(byName('\\code').freed).toBe(codeSize)
    expect(byName('main.ts').status).toBe('removed')
    expect(byName('b.jpg').status).toBe('kept')
    expect(byName('b.jpg').freed).toBe(0)
    expect(l.freedBytes).toBe(codeSize) // main.ts not double counted
    expect(l.pendingBytes).toBe(0)
    // b.jpg still exists and stays hidden; un-resolving brings it back
    expect(ix2.view.matched[ix2.findByPath(path.join(root, 'Pictures', 'b.jpg'))]).toBe(0)
    ix2.setResolved(ix2.findByPath(path.join(root, 'Pictures', 'b.jpg')), false)
    expect(ix2.view.matched[ix2.findByPath(path.join(root, 'Pictures', 'b.jpg'))]).toBe(1)
    expect(ix2.ledger().resolvedCount).toBe(2)
  })
})
