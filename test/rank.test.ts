import { describe, it, expect } from 'vitest'
import { staleness, lastUsedOf, fileScore, hash53, DAY_MS } from '../src/main/rank/score'
import { categorizeDir, categorizeFile, extOf, tipsFor } from '../src/main/rank/categories'
import type { Category } from '../src/shared/types'

describe('staleness', () => {
  it('is 0 for just-used and approaches 1', () => {
    expect(staleness(0, 180)).toBe(0)
    expect(staleness(180, 180)).toBeCloseTo(1 - Math.exp(-1))
    expect(staleness(3 * 180, 180)).toBeGreaterThan(0.94)
    expect(staleness(10000, 180)).toBeLessThanOrEqual(1)
  })
  it('is monotonic', () => {
    let prev = -1
    for (let d = 0; d < 2000; d += 50) {
      const s = staleness(d, 180)
      expect(s).toBeGreaterThan(prev)
      prev = s
    }
  })
  it('scores bytes × staleness × weight', () => {
    const now = Date.UTC(2026, 0, 1)
    const lu = now - 180 * DAY_MS
    expect(fileScore(1e9, lu, 1, 180, now)).toBeCloseTo(1e9 * (1 - Math.exp(-1)), -3)
    expect(fileScore(1e9, lu, 0, 180, now)).toBe(0)
  })
})

describe('lastUsedOf', () => {
  it('baseline mode ignores later reads', () => {
    // mtime 100, first seen atime 200, current atime 900 (bumped by a preview)
    expect(lastUsedOf('baseline', 100, 900, 200)).toBe(200)
    expect(lastUsedOf('current', 100, 900, 200)).toBe(900)
    expect(lastUsedOf('mtime', 100, 900, 200)).toBe(100)
  })
  it('never goes below mtime', () => {
    expect(lastUsedOf('baseline', 500, 100, 100)).toBe(500)
  })
})

describe('hash53', () => {
  it('is stable and distinguishes paths', () => {
    expect(hash53('c:\\a\\b.txt')).toBe(hash53('c:\\a\\b.txt'))
    expect(hash53('c:\\a\\b.txt')).not.toBe(hash53('c:\\a\\c.txt'))
    expect(Number.isSafeInteger(hash53('x'))).toBe(true)
  })
})

describe('categories', () => {
  const dir = (p: string, parent: Category = 'other', programDirs?: Set<string>): Category => {
    const lower = p.toLowerCase()
    const depth = lower.slice(3).split('\\').length
    return categorizeDir({ pathLower: lower, nameLower: lower.slice(lower.lastIndexOf('\\') + 1), depth, parent, programDirs })
  }

  it.each<[string, Category, Category]>([
    ['C:\\Windows', 'other', 'system'],
    ['C:\\Windows\\WinSxS', 'system', 'system'],
    ['C:\\Windows\\Temp', 'system', 'cache'],
    ['C:\\Windows\\System32\\Temp', 'system', 'system'],
    ['C:\\Windows.old', 'other', 'system'],
    ['C:\\Program Files', 'other', 'program'],
    ['C:\\Program Files\\Steam\\steamapps', 'program', 'game'],
    ['C:\\Program Files\\Steam\\steamapps\\common\\SomeGame', 'game', 'game'],
    ['C:\\Program Files\\Foo\\cache', 'program', 'cache'],
    ['C:\\Users\\me\\code\\proj\\node_modules', 'other', 'dev'],
    ['C:\\Users\\me\\code\\proj\\node_modules\\x\\lib', 'dev', 'dev'],
    ['C:\\Users\\me\\AppData\\Local\\Temp', 'other', 'cache'],
    ['C:\\Users\\me\\AppData\\Local\\Programs', 'other', 'program'],
    ['C:\\Users\\me\\Downloads', 'other', 'download'],
    ['C:\\Users\\me\\Pictures', 'other', 'other'],
    ['C:\\$Recycle.Bin', 'other', 'cache'],
  ])('%s (parent %s) -> %s', (p, parent, want) => {
    expect(dir(p, parent)).toBe(want)
  })

  it('uses registry install locations', () => {
    expect(dir('C:\\Tools\\Foo', 'other', new Set(['c:\\tools\\foo']))).toBe('program')
  })

  it.each<[string, Category, number, Category]>([
    ['photo.jpg', 'other', 4, 'media'],
    ['photo.jpg', 'download', 4, 'media'],
    ['texture.png', 'game', 6, 'game'],
    ['setup.exe', 'download', 4, 'download'],
    ['setup.exe', 'other', 4, 'download'],
    ['report.pdf', 'other', 4, 'document'],
    ['hiberfil.sys', 'other', 1, 'system'],
    ['crash.dmp', 'other', 3, 'cache'],
    ['notes.xyz', 'other', 3, 'other'],
  ])('file %s in %s -> %s', (name, parent, depth, want) => {
    expect(categorizeFile(name, extOf(name), parent, depth)).toBe(want)
  })

  it('extracts extensions', () => {
    expect(extOf('a.tar.gz')).toBe('gz')
    expect(extOf('.gitignore')).toBe('')
    expect(extOf('noext')).toBe('')
    expect(extOf('weird.')).toBe('')
  })

  it('gives tips for Windows-managed files', () => {
    expect(tipsFor('c:\\hiberfil.sys')[0]).toMatch(/powercfg/)
    expect(tipsFor('c:\\windows\\winsxs')[0]).toMatch(/Dism/)
    expect(tipsFor('c:\\users\\me\\a.txt')).toEqual([])
  })
})
