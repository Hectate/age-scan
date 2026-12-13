// Perceptual hashing and near-duplicate grouping. Pure functions (no I/O).

export type Hash64 = [hi: number, lo: number]

const COS = (() => {
  // COS[u * 32 + x] = cos((2x + 1) u π / 64)
  const t = new Float64Array(32 * 32)
  for (let u = 0; u < 32; u++) for (let x = 0; x < 32; x++) t[u * 32 + x] = Math.cos(((2 * x + 1) * u * Math.PI) / 64)
  return t
})()

function bitsToHash(bits: boolean[]): Hash64 {
  let hi = 0
  let lo = 0
  for (let i = 0; i < 32; i++) hi = (hi << 1) | (bits[i] ? 1 : 0)
  for (let i = 32; i < 64; i++) lo = (lo << 1) | (bits[i] ? 1 : 0)
  return [hi >>> 0, lo >>> 0]
}

/** BGRA (or RGBA, order doesn't matter much for luma here) 32x32 bitmap -> 1024 gray values. */
export function grayFromBGRA(buf: Uint8Array, w = 32, h = 32): Float64Array {
  const g = new Float64Array(w * h)
  for (let i = 0; i < w * h; i++) g[i] = 0.114 * buf[i * 4] + 0.587 * buf[i * 4 + 1] + 0.299 * buf[i * 4 + 2]
  return g
}

export function stddev(g: Float64Array): number {
  let s = 0
  for (const v of g) s += v
  const m = s / g.length
  let q = 0
  for (const v of g) q += (v - m) * (v - m)
  return Math.sqrt(q / g.length)
}

/** pHash: 2D DCT of a 32x32 grayscale image, low 8x8 frequencies compared with their median. */
export function pHash(gray: Float64Array): Hash64 {
  // rows: tmp[y][u] for u < 8
  const tmp = new Float64Array(32 * 8)
  for (let y = 0; y < 32; y++)
    for (let u = 0; u < 8; u++) {
      let s = 0
      for (let x = 0; x < 32; x++) s += gray[y * 32 + x] * COS[u * 32 + x]
      tmp[y * 8 + u] = s
    }
  const coef = new Float64Array(64)
  for (let v = 0; v < 8; v++)
    for (let u = 0; u < 8; u++) {
      let s = 0
      for (let y = 0; y < 32; y++) s += tmp[y * 8 + u] * COS[v * 32 + y]
      coef[v * 8 + u] = s
    }
  const sorted = Array.from(coef.slice(1)).sort((a, b) => a - b)
  const median = (sorted[31] + sorted[32]) / 2
  return bitsToHash(Array.from(coef, (c) => c > median))
}

/** dHash: 9x8 box-sampled gray, each pixel compared with its right neighbour. */
export function dHash(gray: Float64Array): Hash64 {
  const small = new Float64Array(9 * 8)
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 9; x++) {
      const x0 = Math.floor((x * 32) / 9)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * 32) / 9))
      let s = 0
      let n = 0
      for (let yy = y * 4; yy < y * 4 + 4; yy++)
        for (let xx = x0; xx < x1; xx++) {
          s += gray[yy * 32 + xx]
          n++
        }
      small[y * 9 + x] = s / n
    }
  const bits: boolean[] = []
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits.push(small[y * 9 + x] < small[y * 9 + x + 1])
  return bitsToHash(bits)
}

export function toHex(h: Hash64): string {
  return h[0].toString(16).padStart(8, '0') + h[1].toString(16).padStart(8, '0')
}
export function fromHex(s: string): Hash64 {
  return [parseInt(s.slice(0, 8), 16) >>> 0, parseInt(s.slice(8, 16), 16) >>> 0]
}

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}
export function hamming(a: Hash64, b: Hash64): number {
  return popcount((a[0] ^ b[0]) >>> 0) + popcount((a[1] ^ b[1]) >>> 0)
}

/** BK-tree for "all items within distance d" queries on 64-bit hashes. */
export class BKTree {
  private root: { id: number; h: Hash64; kids: Map<number, unknown> } | null = null
  add(id: number, h: Hash64): void {
    type Node = { id: number; h: Hash64; kids: Map<number, Node> }
    const node: Node = { id, h, kids: new Map() }
    if (!this.root) {
      this.root = node
      return
    }
    let cur = this.root as Node
    for (;;) {
      const d = hamming(cur.h, h)
      const next = cur.kids.get(d)
      if (!next) {
        cur.kids.set(d, node)
        return
      }
      cur = next
    }
  }
  query(h: Hash64, max: number): number[] {
    type Node = { id: number; h: Hash64; kids: Map<number, Node> }
    const out: number[] = []
    if (!this.root) return out
    const stack: Node[] = [this.root as Node]
    while (stack.length) {
      const n = stack.pop()!
      const d = hamming(n.h, h)
      if (d <= max) out.push(n.id)
      for (const [k, child] of n.kids) if (k >= d - max && k <= d + max) stack.push(child)
    }
    return out
  }
}

class UnionFind {
  p: Int32Array
  constructor(n: number) {
    this.p = new Int32Array(n).map((_, i) => i)
  }
  find(x: number): number {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]]
      x = this.p[x]
    }
    return x
  }
  union(a: number, b: number): void {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.p[ra] = rb
  }
  groups(): number[][] {
    const m = new Map<number, number[]>()
    for (let i = 0; i < this.p.length; i++) {
      const r = this.find(i)
      let g = m.get(r)
      if (!g) m.set(r, (g = []))
      g.push(i)
    }
    return [...m.values()]
  }
}

export interface MediaItem {
  path: string
  size: number
  ext: string
  width: number
  height: number
  bitrate: number
  duration: number
  hasExif: boolean
  exifDate: number
  /** images: [pHash]; videos: one pHash per sampled frame */
  hashes: Hash64[]
  dhash: Hash64 | null
}

const FORMAT_RANK: Record<string, number> = {
  cr2: 5, cr3: 5, nef: 5, arw: 5, dng: 5, orf: 5, rw2: 5, raf: 5, raw: 5,
  tif: 4, tiff: 4, png: 4, bmp: 4, psd: 4,
  heic: 3, heif: 3, avif: 3,
  webp: 2,
  jpg: 1, jpeg: 1,
  gif: 0,
}

/** Positive when a is a better copy to keep than b. */
export function compareQuality(a: MediaItem, b: MediaItem): number {
  const px = a.width * a.height - b.width * b.height
  if (px) return px
  const fr = (FORMAT_RANK[a.ext] ?? 1) - (FORMAT_RANK[b.ext] ?? 1)
  if (fr) return fr
  const br = (a.bitrate || 0) - (b.bitrate || 0)
  if (br) return br
  const sz = a.size - b.size
  if (sz) return sz
  if (a.hasExif !== b.hasExif) return a.hasExif ? 1 : -1
  if (a.exifDate && b.exifDate) return b.exifDate - a.exifDate // earlier capture wins
  return 0
}

export function bestIndex(items: MediaItem[]): number {
  let best = 0
  for (let i = 1; i < items.length; i++) if (compareQuality(items[i], items[best]) > 0) best = i
  return best
}

function videoDistance(a: MediaItem, b: MediaItem): number {
  const n = Math.min(a.hashes.length, b.hashes.length)
  if (!n) return 64
  let s = 0
  for (let i = 0; i < n; i++) s += hamming(a.hashes[i], b.hashes[i])
  return s / n
}

export interface NearGroup {
  kind: 'same-image' | 'related'
  members: number[]
  best: number // index into members, -1 for related
}

/**
 * same-image: pHash ≤ sameBits and dHash ≤ sameBits + 4 (resizes, re-encodes)
 * related:    pHash ≤ relatedBits (crops, colour edits) linking two or more same-image clusters/singles
 */
export function groupImages(items: MediaItem[], sameBits: number, relatedBits: number): NearGroup[] {
  const tree = new BKTree()
  items.forEach((it, i) => tree.add(i, it.hashes[0]))
  const same = new UnionFind(items.length)
  const rel = new UnionFind(items.length)
  items.forEach((it, i) => {
    for (const j of tree.query(it.hashes[0], relatedBits)) {
      if (j <= i) continue
      rel.union(i, j)
      const pd = hamming(it.hashes[0], items[j].hashes[0])
      const dd = it.dhash && items[j].dhash ? hamming(it.dhash, items[j].dhash!) : 0
      if (pd <= sameBits && dd <= sameBits + 4) same.union(i, j)
    }
  })
  return collect(items, same, rel)
}

export function groupVideos(items: MediaItem[], sameBits: number, relatedBits: number): NearGroup[] {
  const order = items.map((_, i) => i).sort((a, b) => items[a].duration - items[b].duration)
  const same = new UnionFind(items.length)
  const rel = new UnionFind(items.length)
  for (let x = 0; x < order.length; x++) {
    const a = items[order[x]]
    for (let y = x + 1; y < order.length; y++) {
      const b = items[order[y]]
      const tol = Math.max(2, a.duration * 0.02)
      if (b.duration - a.duration > tol) break
      const d = videoDistance(a, b)
      if (d <= relatedBits) rel.union(order[x], order[y])
      if (d <= sameBits + 2) same.union(order[x], order[y])
    }
  }
  return collect(items, same, rel)
}

function collect(items: MediaItem[], same: UnionFind, rel: UnionFind): NearGroup[] {
  const out: NearGroup[] = []
  const sameGroups = same.groups()
  for (const g of sameGroups) {
    if (g.length < 2) continue
    out.push({ kind: 'same-image', members: g, best: bestIndex(g.map((i) => items[i])) })
  }
  for (const g of rel.groups()) {
    if (g.length < 2) continue
    const clusters = new Set(g.map((i) => same.find(i)))
    if (clusters.size < 2) continue // fully explained by a same-image group
    out.push({ kind: 'related', members: g, best: -1 })
  }
  return out
}
