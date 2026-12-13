// Near-duplicate photos and videos. Runs in the main process because image decoding uses
// Electron's nativeImage (Windows shell thumbnails: covers JPEG/PNG/HEIC/RAW when codecs are installed).
// Every file read is logged in self_reads; results are cached in the media table by path+size+mtime.
import { nativeImage } from 'electron'
import { imageSizeFromFile } from 'image-size/fromFile'
import exifr from 'exifr'
import { type Db, tx } from '../db/db'
import type { ScanIndex } from '../index/scanIndex'
import { IMAGE_EXTS, VIDEO_EXTS, CAT_INDEX } from '../rank/categories'
import { FLAG, type DupProgress } from '../../shared/types'
import {
  dHash,
  fromHex,
  grayFromBGRA,
  groupImages,
  groupVideos,
  pHash,
  stddev,
  toHex,
  type MediaItem,
  type NearGroup,
} from './phash'
import { grabGrayFrame, probe, ffmpegPath } from './ffmpeg'

const SKIP_CATS = new Set([CAT_INDEX.system, CAT_INDEX.program, CAT_INDEX.game, CAT_INDEX.cache, CAT_INDEX.dev])
const VIDEO_FRAMES = 10

interface Row {
  path: string
  size: number
  mtime: number
  kind: string
  width: number | null
  height: number | null
  format: string | null
  bitrate: number | null
  duration: number | null
  exif_camera: string | null
  exif_date: number | null
  phash: string | null
  dhash: string | null
  frame_hashes: string | null
  error: string | null
}

async function pool<T>(items: T[], n: number, fn: (t: T, i: number) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++
        await fn(items[i], i)
      }
    }),
  )
}

export class MediaDupes {
  running = false
  constructor(
    private db: Db,
    _thumbDir: string,
    private progress: (p: DupProgress) => void,
  ) {}

  info(path: string): Row | null {
    return (this.db.prepare('SELECT * FROM media WHERE path = ?').get(path.toLowerCase()) as Row | undefined) ?? null
  }

  async run(ix: ScanIndex, opts: { sameBits: number; relatedBits: number }): Promise<void> {
    if (this.running) throw new Error('Media duplicate search already running')
    this.running = true
    try {
      await this.runInner(ix, opts)
    } finally {
      this.running = false
    }
  }

  private async runInner(ix: ScanIndex, opts: { sameBits: number; relatedBits: number }): Promise<void> {
    const imgExt = new Set<number>()
    const vidExt = new Set<number>()
    ix.extNames.forEach((e, k) => {
      if (IMAGE_EXTS.has(e)) imgExt.add(k)
      if (VIDEO_EXTS.has(e)) vidExt.add(k)
    })
    const images: number[] = []
    const videos: number[] = []
    for (let i = 0; i < ix.n; i++) {
      if (ix.isDir[i] || SKIP_CATS.has(ix.cat[i]) || ix.flags[i] & (FLAG.PLACEHOLDER | FLAG.REPARSE)) continue
      if (imgExt.has(ix.ext[i]) && ix.size[i] >= 20 * 1024) images.push(i)
      else if (vidExt.has(ix.ext[i]) && ix.size[i] >= 1024 * 1024) videos.push(i)
    }
    const hasFfmpeg = ffmpegPath() !== null
    const total = images.length + (hasFfmpeg ? videos.length : 0)
    let done = 0
    this.progress({ phase: 'media', done, total })

    const getRow = this.db.prepare('SELECT * FROM media WHERE path = ?')
    const putRow = this.db.prepare(
      `INSERT OR REPLACE INTO media (path, size, mtime, kind, width, height, format, bitrate, duration, exif_camera, exif_date, phash, dhash, frame_hashes, error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    const logRead = this.db.prepare('INSERT INTO self_reads (path, read_at, reason) VALUES (?,?,?)')

    const imgItems: MediaItem[] = []
    const vidItems: MediaItem[] = []

    const toItem = (r: Row, path: string): MediaItem | null => {
      if (r.error || !r.phash && !r.frame_hashes) return null
      return {
        path,
        size: r.size,
        ext: r.format ?? '',
        width: r.width ?? 0,
        height: r.height ?? 0,
        bitrate: r.bitrate ?? 0,
        duration: r.duration ?? 0,
        hasExif: !!r.exif_camera,
        exifDate: r.exif_date ?? 0,
        hashes: r.frame_hashes ? (JSON.parse(r.frame_hashes) as string[]).map(fromHex) : [fromHex(r.phash!)],
        dhash: r.dhash ? fromHex(r.dhash) : null,
      }
    }

    // ---- images ----
    await pool(images, 4, async (i) => {
      const path = ix.path(i)
      const key = path.toLowerCase()
      const ext = ix.extNames[ix.ext[i]]
      let r = getRow.get(key) as Row | undefined
      if (!r || r.size !== ix.size[i] || r.mtime !== ix.mtime[i]) {
        r = await this.hashImage(path, ext, ix.size[i], ix.mtime[i])
        putRow.run(key, r.size, r.mtime, 'image', r.width, r.height, r.format, null, null, r.exif_camera, r.exif_date, r.phash, r.dhash, null, r.error)
        logRead.run(path, Date.now(), 'media-hash')
      }
      const it = toItem(r, path)
      if (it) imgItems.push(it)
      if (++done % 25 === 0) this.progress({ phase: 'media', done, total })
    })

    // ---- videos ----
    if (hasFfmpeg)
      await pool(videos, 2, async (i) => {
        const path = ix.path(i)
        const key = path.toLowerCase()
        const ext = ix.extNames[ix.ext[i]]
        let r = getRow.get(key) as Row | undefined
        if (!r || r.size !== ix.size[i] || r.mtime !== ix.mtime[i]) {
          r = await this.hashVideo(path, ext, ix.size[i], ix.mtime[i])
          putRow.run(key, r.size, r.mtime, 'video', r.width, r.height, r.format, r.bitrate, r.duration, null, null, null, null, r.frame_hashes, r.error)
          logRead.run(path, Date.now(), 'media-hash')
        }
        const it = toItem(r, path)
        if (it) vidItems.push(it)
        if (++done % 5 === 0) this.progress({ phase: 'media', done, total })
      })

    const store = (items: MediaItem[], groups: NearGroup[]): void => {
      const insG = this.db.prepare('INSERT INTO dup_groups (kind, hash, size, wasted, suggested_keep) VALUES (?,?,?,?,?)')
      const insM = this.db.prepare('INSERT INTO dup_members (group_id, ord, path) VALUES (?,?,?)')
      for (const g of groups) {
        const members = g.members.map((m) => items[m])
        // keep the suggested copy first in the stored order
        if (g.best > 0) members.unshift(...members.splice(g.best, 1))
        const total = members.reduce((a, m) => a + m.size, 0)
        const maxSize = Math.max(...members.map((m) => m.size))
        const wasted = g.kind === 'same-image' ? total - members[0].size : total - maxSize
        const gid = Number(
          insG.run(g.kind, toHex(members[0].hashes[0]), maxSize, wasted, g.best >= 0 ? 0 : -1).lastInsertRowid,
        )
        members.forEach((m, k) => insM.run(gid, k, m.path))
      }
    }

    tx(this.db, () => {
      this.db.exec("DELETE FROM dup_members WHERE group_id IN (SELECT id FROM dup_groups WHERE kind <> 'exact')")
      this.db.exec("DELETE FROM dup_groups WHERE kind <> 'exact'")
      store(imgItems, groupImages(imgItems, opts.sameBits, opts.relatedBits))
      store(vidItems, groupVideos(vidItems, opts.sameBits, opts.relatedBits))
    })
    this.progress({ phase: 'done', done: total, total })
  }

  private async hashImage(path: string, ext: string, size: number, mtime: number): Promise<Row> {
    const r: Row = {
      path, size, mtime, kind: 'image', width: null, height: null, format: ext, bitrate: null, duration: null,
      exif_camera: null, exif_date: null, phash: null, dhash: null, frame_hashes: null, error: null,
    }
    try {
      const dim = await imageSizeFromFile(path)
      r.width = dim.width ?? null
      r.height = dim.height ?? null
    } catch {
      /* format without header support (e.g. some RAW) */
    }
    try {
      const ex = (await exifr.parse(path, { pick: ['Make', 'Model', 'DateTimeOriginal'] })) as
        | { Make?: string; Model?: string; DateTimeOriginal?: Date }
        | undefined
      if (ex?.Make || ex?.Model) r.exif_camera = [ex.Make, ex.Model].filter(Boolean).join(' ')
      if (ex?.DateTimeOriginal instanceof Date) r.exif_date = ex.DateTimeOriginal.getTime()
    } catch {
      /* no exif */
    }
    try {
      const thumb = await nativeImage.createThumbnailFromPath(path, { width: 128, height: 128 })
      if (thumb.isEmpty()) throw new Error('no thumbnail')
      if (!r.width) {
        const s = thumb.getSize()
        r.width = s.width
        r.height = s.height
      }
      const small = thumb.resize({ width: 32, height: 32, quality: 'good' })
      const gray = grayFromBGRA(small.toBitmap())
      if (stddev(gray) < 4) throw new Error('flat image (too little detail to compare)')
      r.phash = toHex(pHash(gray))
      r.dhash = toHex(dHash(gray))
    } catch (e) {
      r.error = String((e as Error).message ?? e)
    }
    return r
  }

  private async hashVideo(path: string, ext: string, size: number, mtime: number): Promise<Row> {
    const r: Row = {
      path, size, mtime, kind: 'video', width: null, height: null, format: ext, bitrate: null, duration: null,
      exif_camera: null, exif_date: null, phash: null, dhash: null, frame_hashes: null, error: null,
    }
    try {
      const info = await probe(path)
      if (!info || !info.duration) throw new Error('no video stream')
      r.width = info.width
      r.height = info.height
      r.bitrate = info.bitrate
      r.duration = info.duration
      const hashes: string[] = []
      for (let k = 0; k < VIDEO_FRAMES; k++) {
        const t = info.duration * ((k + 0.5) / VIDEO_FRAMES)
        // frames must stay aligned between videos, so retry slightly later instead of skipping
        const frame = (await grabGrayFrame(path, t).catch(() => null)) ?? (await grabGrayFrame(path, t + 1).catch(() => null))
        if (!frame) throw new Error('could not decode frame at ' + t.toFixed(1) + 's')
        hashes.push(toHex(pHash(Float64Array.from(frame))))
      }
      r.frame_hashes = JSON.stringify(hashes)
    } catch (e) {
      r.error = String((e as Error).message ?? e)
    }
    return r
  }
}
