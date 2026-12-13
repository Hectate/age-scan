import { describe, it, expect } from 'vitest'
import {
  pHash,
  dHash,
  hamming,
  toHex,
  fromHex,
  BKTree,
  groupImages,
  groupVideos,
  bestIndex,
  type MediaItem,
  type Hash64,
} from '../src/main/dupes/phash'
import { assertPipeOnly, frameArgs, ffprobeArgs } from '../src/main/dupes/ffmpeg'

/** deterministic pseudo-random */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** A synthetic "photo": detailed blobs on a gradient (at 32x32, real photos have a lot of structure). */
function scene(seed: number): Float64Array {
  const r = rng(seed)
  const blobs = Array.from({ length: 14 }, () => ({ x: r() * 32, y: r() * 32, s: 1.5 + r() * 5, v: r() * 240 - 120 }))
  const g = new Float64Array(1024)
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      let v = 60 + x * 3
      for (const b of blobs) v += b.v * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s))
      g[y * 32 + x] = v
    }
  return g
}
const noisy = (g: Float64Array, amt: number, seed: number): Float64Array => {
  const r = rng(seed)
  return g.map((v) => v + (r() - 0.5) * amt)
}
const brighter = (g: Float64Array, k: number): Float64Array => g.map((v) => v * k + 10)
/** crop: zoom into the top-left 30x30 (~6% crop) and resample back to 32x32 */
const crop = (g: Float64Array): Float64Array => {
  const out = new Float64Array(1024)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) out[y * 32 + x] = g[Math.floor((y * 30) / 32) * 32 + Math.floor((x * 30) / 32)]
  return out
}

const item = (path: string, g: Float64Array, extra: Partial<MediaItem> = {}): MediaItem => ({
  path,
  size: 1000,
  ext: 'jpg',
  width: 100,
  height: 100,
  bitrate: 0,
  duration: 0,
  hasExif: false,
  exifDate: 0,
  hashes: [pHash(g)],
  dhash: dHash(g),
  ...extra,
})

describe('perceptual hashes', () => {
  const a = scene(1)
  it('are robust to noise and brightness (re-encode)', () => {
    expect(hamming(pHash(a), pHash(noisy(a, 6, 2)))).toBeLessThanOrEqual(6)
    expect(hamming(pHash(a), pHash(brighter(a, 1.2)))).toBeLessThanOrEqual(6)
    expect(hamming(dHash(a), dHash(noisy(a, 6, 3)))).toBeLessThanOrEqual(10)
  })
  it('separate different scenes', () => {
    for (let s = 2; s < 12; s++) expect(hamming(pHash(a), pHash(scene(s)))).toBeGreaterThan(14)
  })
  it('round-trip hex', () => {
    const h = pHash(a)
    expect(fromHex(toHex(h))).toEqual(h)
    expect(toHex(h)).toHaveLength(16)
  })
  it('hamming counts bits', () => {
    const z: Hash64 = [0, 0]
    expect(hamming(z, [0xffffffff, 0])).toBe(32)
    expect(hamming(z, [1, 0x80000000])).toBe(2)
  })
})

describe('BK-tree', () => {
  it('finds everything within distance', () => {
    const t = new BKTree()
    const hs: Hash64[] = Array.from({ length: 300 }, (_, i) => pHash(scene(i + 100)))
    hs.forEach((h, i) => t.add(i, h))
    for (const q of [0, 50, 299]) {
      const got = new Set(t.query(hs[q], 10))
      const want = hs.map((h, i) => [i, hamming(h, hs[q])] as const).filter(([, d]) => d <= 10).map(([i]) => i)
      expect([...got].sort()).toEqual(want.sort())
    }
  })
})

describe('grouping', () => {
  const base = scene(42)
  const original = item('C:\\Pictures\\IMG_1.jpg', base, { width: 4000, height: 3000, hasExif: true, size: 5e6 })
  const resized = item('C:\\Downloads\\IMG_1_small.jpg', noisy(base, 4, 9), { width: 2000, height: 1500, size: 1e6 })
  const reenc = item('C:\\Backup\\IMG_1.jpg', brighter(base, 1.05), { width: 4000, height: 3000, size: 2e6 })
  const cropped = item('C:\\Pictures\\IMG_1_crop.jpg', crop(base), { width: 3000, height: 2250 })
  const other = item('C:\\Pictures\\other.jpg', scene(77))

  it('groups resize + re-encode as the same image and suggests the original', () => {
    const items = [resized, other, original, reenc]
    const g = groupImages(items, 6, 18).filter((x) => x.kind === 'same-image')
    expect(g).toHaveLength(1)
    expect(g[0].members.map((m) => items[m].path).sort()).toEqual([original.path, resized.path, reenc.path].sort())
    expect(items[g[0].members[g[0].best]].path).toBe(original.path)
  })

  it('does not group unrelated images', () => {
    const g = groupImages([original, other], 6, 14)
    expect(g).toHaveLength(0)
  })

  it('reports a small crop as related, not same', () => {
    const items = [original, cropped, other]
    const g = groupImages(items, 6, 18)
    expect(g.some((x) => x.kind === 'same-image')).toBe(false)
    const rel = g.find((x) => x.kind === 'related')
    expect(rel).toBeTruthy()
    expect(rel!.members.map((m) => items[m].path).sort()).toEqual([original.path, cropped.path].sort())
    expect(rel!.best).toBe(-1)
  })

  it('prefers resolution, then lossless format, then exif', () => {
    const a = item('a.jpg', base, { width: 100, height: 100 })
    const b = item('b.png', base, { width: 100, height: 100, ext: 'png' })
    const c = item('c.jpg', base, { width: 200, height: 100 })
    expect(bestIndex([a, b])).toBe(1)
    expect(bestIndex([a, b, c])).toBe(2)
    const e = item('e.jpg', base, { hasExif: true })
    expect(bestIndex([a, e])).toBe(1)
  })

  it('groups re-encoded videos by aligned frame hashes and duration', () => {
    const frames = Array.from({ length: 10 }, (_, k) => scene(500 + k))
    const v1 = item('v1.mp4', frames[0], { hashes: frames.map(pHash), duration: 120, width: 1920, height: 1080, bitrate: 8e6 })
    const v2 = item('v2.mp4', frames[0], {
      hashes: frames.map((f, k) => pHash(noisy(f, 5, k))),
      duration: 120.4,
      width: 1280,
      height: 720,
      bitrate: 2e6,
    })
    const v3 = item('v3.mp4', frames[0], { hashes: frames.map((_, k) => pHash(scene(900 + k))), duration: 120 })
    const v4 = item('v4.mp4', frames[0], { hashes: frames.map(pHash), duration: 300 })
    const items = [v1, v2, v3, v4]
    const g = groupVideos(items, 6, 14).filter((x) => x.kind === 'same-image')
    expect(g).toHaveLength(1)
    expect(g[0].members.map((m) => items[m].path).sort()).toEqual(['v1.mp4', 'v2.mp4'])
    expect(items[g[0].members[g[0].best]].path).toBe('v1.mp4')
  })
})

describe('ffmpeg arguments (safety)', () => {
  it('frame extraction only writes to a pipe', () => {
    expect(() => assertPipeOnly(frameArgs('C:\\x\\a b.mp4', 12.5))).not.toThrow()
    expect(frameArgs('C:\\x.mp4', 1).at(-1)).toBe('pipe:1')
    expect(frameArgs('C:\\x.mp4', 1)).not.toContain('-y')
  })
  it('rejects output files and overwrite flags', () => {
    expect(() => assertPipeOnly(['-i', 'in.mp4', 'out.mp4'])).toThrow()
    expect(() => assertPipeOnly(['-i', 'in.mp4', 'out.mp4', 'pipe:1'])).toThrow()
    expect(() => assertPipeOnly(['-y', '-i', 'in.mp4', 'pipe:1'])).toThrow()
  })
  it('ffprobe gets the input via -i', () => {
    const a = ffprobeArgs('C:\\a.mp4')
    expect(a[a.indexOf('-i') + 1]).toBe('C:\\a.mp4')
  })
})
