// Electron main process: window, IPC, background workers.
// SAFETY: the renderer has no Node access; it can only call the narrow IPC API below,
// none of which removes, moves or modifies user files.
import { app, BrowserWindow, ipcMain, shell, clipboard, dialog, nativeImage } from 'electron'
import { Worker } from 'node:worker_threads'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openDb, getSetting, setSetting, type Db } from './db/db'
import { ScanIndex, scanRowToInfo } from './index/scanIndex'
import { basketAdd, basketForget, basketItems, buildStaging, exportManifest } from './basket/basket'
import { hash53 } from './rank/score'
import {
  DEFAULT_SETTINGS,
  EMPTY_FILTER,
  type Filter,
  type RankSettings,
  type AnnotationStatus,
  type DupGroup,
} from '../shared/types'
import { MediaDupes } from './dupes/media'

const here = path.dirname(fileURLToPath(import.meta.url))

app.setName('age-scan')
// AGE_SCAN_USER_DATA lets tests and drivers use a separate database folder
if (process.env.AGE_SCAN_USER_DATA) app.setPath('userData', process.env.AGE_SCAN_USER_DATA)
const userDir = app.getPath('userData')
fs.mkdirSync(userDir, { recursive: true })
const dbFile = path.join(userDir, 'age-scan.db')
const thumbDir = path.join(userDir, 'thumbs')
fs.mkdirSync(thumbDir, { recursive: true })
const db: Db = openDb(dbFile)

let win: BrowserWindow | null = null
let index: ScanIndex | null = null
let settings: RankSettings = { ...DEFAULT_SETTINGS, ...getSetting(db, 'rank', DEFAULT_SETTINGS) }
settings.weights = { ...DEFAULT_SETTINGS.weights, ...settings.weights }
for (const k of Object.keys(settings.weights) as (keyof typeof settings.weights)[])
  settings.weights[k] = Math.min(1, Math.max(0, settings.weights[k]))
let filter: Filter = { ...EMPTY_FILTER }
let scanWorker: Worker | null = null
let dupWorker: Worker | null = null
const media = new MediaDupes(db, thumbDir, (p) => send('dupes:progress', p))

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload)
}

function listScans(): ReturnType<typeof scanRowToInfo>[] {
  // older scans of a root keep their row for the free-space history but have no data to open
  return (
    db
      .prepare(
        "SELECT * FROM scans s WHERE finished_at IS NOT NULL AND EXISTS (SELECT 1 FROM scan_arrays a WHERE a.scan_id = s.id AND a.name = 'parent') ORDER BY id DESC",
      )
      .all() as never[]
  ).map(
    scanRowToInfo,
  )
}

function openScan(id: number): void {
  index = ScanIndex.load(db, id)
  index.compute(settings, filter)
  setSetting(db, 'lastScan', id)
  send('index:changed', id)
}

function requireIndex(): ScanIndex {
  if (!index) throw new Error('No scan loaded')
  return index
}

function drives(): { root: string; total: number; free: number }[] {
  const out: { root: string; total: number; free: number }[] = []
  for (let c = 67; c <= 90; c++) {
    const root = String.fromCharCode(c) + ':\\'
    try {
      const s = fs.statfsSync(root)
      out.push({ root, total: s.blocks * s.bsize, free: s.bavail * s.bsize })
    } catch {
      /* no drive */
    }
  }
  return out
}

// ---------------- IPC ----------------
const handle = <A extends unknown[], R>(ch: string, fn: (...a: A) => R | Promise<R>): void => {
  ipcMain.handle(ch, (_e, ...args) => fn(...(args as A)))
}

handle('app:info', () => ({ dbFile, version: app.getVersion() }))
handle('drives:list', drives)
handle('scans:list', listScans)
handle('scans:open', (id: number) => openScan(id))
handle('scans:current', () => (index ? index.info : null))

handle('scans:start', (root: string) => {
  if (scanWorker) throw new Error('A scan is already running')
  scanWorker = new Worker(path.join(here, 'scanWorker.js'), { workerData: { dbFile, root } })
  scanWorker.on('message', (m: { type: string; p?: unknown; res?: { scanId: number }; error?: string }) => {
    if (m.type === 'progress') send('scan:progress', m.p)
    else if (m.type === 'done') {
      scanWorker = null
      openScan(m.res!.scanId)
      send('scan:done', m.res)
    } else if (m.type === 'error') {
      scanWorker = null
      send('scan:error', m.error)
    }
  })
  scanWorker.on('error', (e) => {
    scanWorker = null
    send('scan:error', String(e))
  })
  return true
})
handle('scans:cancel', async () => {
  // stops the read-only walker; the partial scan is left unfinished and ignored
  await scanWorker?.terminate()
  scanWorker = null
  return true
})

handle('view:get', () => ({ settings, filter }))
handle('view:set', (patch: { settings?: RankSettings; filter?: Filter }) => {
  if (patch.settings) {
    settings = patch.settings
    setSetting(db, 'rank', settings)
  }
  if (patch.filter) filter = patch.filter
  index?.compute(settings, filter)
  return true
})

handle('index:summary', () => {
  const ix = requireIndex()
  return {
    info: ix.info,
    root: ix.rootRow(),
    categories: ix.categorySummary(),
    extensions: ix.extensionSummary(),
    drives: drives(),
    prefetch: ix.lastRun.size > 0,
    progress: (({ resolvedCount, resolvedBytes, freedBytes, pendingBytes }) => ({ resolvedCount, resolvedBytes, freedBytes, pendingBytes }))(ix.ledger()),
  }
})
handle('tree:children', (id: number) => requireIndex().children(id))
handle('tree:top', (limit: number) => requireIndex().topFiles(limit))
handle('tree:pathToRoot', (id: number) => {
  const ix = requireIndex()
  const chain: number[] = []
  for (let i = id; i >= 0; i = ix.parent[i]) chain.unshift(i)
  return chain
})
handle('tree:find', (p: string) => requireIndex().findByPath(p))
handle('entry:details', (id: number) => requireIndex().details(id))
handle('entry:reveal', (id: number) => shell.showItemInFolder(requireIndex().path(id)))
handle('path:reveal', (p: string) => shell.showItemInFolder(p))
handle('entry:copyPath', (id: number) => clipboard.writeText(requireIndex().path(id)))
handle('path:copy', (p: string) => clipboard.writeText(p))

handle('entry:annotate', (id: number, status: AnnotationStatus | null, note: string) => {
  const ix = requireIndex()
  const p = ix.path(id).toLowerCase()
  if (!status && !note) db.prepare('DELETE FROM annotations WHERE path = ?').run(p)
  else
    db.prepare('INSERT OR REPLACE INTO annotations (path, status, note, updated_at) VALUES (?,?,?,?)').run(
      p,
      status,
      note ?? '',
      Date.now(),
    )
  ix.loadAnnotations()
  ix.compute(settings, filter)
  return true
})

// ---- resolutions: database notes only, marking never touches the file ----
handle('entry:resolve', (id: number, on: boolean) => {
  requireIndex().setResolved(id, on)
  return true
})
handle('resolutions:forget', (p: string) => {
  db.prepare('DELETE FROM resolutions WHERE path = ?').run(p.toLowerCase())
  index?.loadResolutions()
  index?.compute(settings, filter)
  return true
})
handle('resolutions:ledger', () => requireIndex().ledger())

handle('entry:thumbnail', async (id: number) => thumbnail(requireIndex().path(id)))
handle('path:thumbnail', async (p: string) => thumbnail(p))

handle('programs:list', () => requireIndex().programs())
handle('system:openInstalledApps', () => shell.openExternal('ms-settings:appsfeatures'))
handle('system:openStorageSettings', () => shell.openExternal('ms-settings:storagesense'))

handle('dupes:start', (minSize: number, includePrograms: boolean) => {
  if (dupWorker) throw new Error('Duplicate search already running')
  dupWorker = new Worker(path.join(here, 'dupWorker.js'), { workerData: { dbFile, minSize, includePrograms: !!includePrograms } })
  dupWorker.on('message', (m: { type: string; p?: unknown; error?: string }) => {
    if (m.type === 'progress') send('dupes:progress', m.p)
    else if (m.type === 'done') {
      dupWorker = null
      send('dupes:done', null)
    } else if (m.type === 'error') {
      dupWorker = null
      send('dupes:error', m.error)
    }
  })
  return true
})
handle('dupes:startMedia', async (opts: { sameBits: number; relatedBits: number }) => {
  const ix = requireIndex()
  void media.run(ix, opts).then(
    () => send('dupes:done', null),
    (e) => send('dupes:error', String(e)),
  )
  return true
})
handle('dupes:list', (kind: string, offset: number, limit: number): { total: number; groups: DupGroup[] } => {
  const total = (db.prepare('SELECT COUNT(*) c FROM dup_groups WHERE kind = ?').get(kind) as { c: number }).c
  const gs = db
    .prepare('SELECT * FROM dup_groups WHERE kind = ? ORDER BY wasted DESC LIMIT ? OFFSET ?')
    .all(kind, limit, offset) as { id: number; kind: DupGroup['kind']; hash: string; size: number; wasted: number; suggested_keep: number }[]
  const mem = db.prepare('SELECT path FROM dup_members WHERE group_id = ? ORDER BY ord')
  return {
    total,
    groups: gs.map((g) => ({
      hash: g.hash,
      size: g.size,
      wasted: g.wasted,
      kind: g.kind,
      suggestedKeep: g.suggested_keep,
      paths: (mem.all(g.id) as { path: string }[]).map((r) => r.path),
    })),
  }
})
handle('dupes:summary', () =>
  db.prepare('SELECT kind, COUNT(*) groups, SUM(wasted) wasted FROM dup_groups GROUP BY kind').all(),
)
handle('media:info', (p: string) => media.info(p))

handle('basket:add', (ids: number[]) => {
  const ix = requireIndex()
  basketAdd(
    db,
    ids.map((i) => ix.path(i)),
  )
  return true
})
handle('basket:addPaths', (paths: string[]) => basketAdd(db, paths))
handle('basket:addMatching', (id: number) => {
  // every file under id that matches the current filter
  const ix = requireIndex()
  const paths: string[] = []
  for (const f of ix.filesUnder(id)) if (ix.view.matched[f]) paths.push(ix.path(f))
  basketAdd(db, paths)
  return paths.length
})
handle('basket:list', () => basketItems(db))
handle('basket:forget', (paths: string[]) => basketForget(db, paths))
handle('basket:exportManifest', async (hashes: boolean) => {
  const r = await dialog.showSaveDialog(win!, {
    title: 'Export archive manifest',
    defaultPath: 'archive-manifest.csv',
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  })
  if (r.canceled || !r.filePath) return null
  const n = await exportManifest(db, r.filePath, hashes)
  return { file: r.filePath, files: n }
})
handle('basket:defaultStaging', () => {
  const d = new Date().toISOString().slice(0, 10)
  return `C:\\ArchiveStaging\\${d}`
})
handle('basket:buildStaging', async (root: string, hashes: boolean) => {
  if (fs.existsSync(root) && fs.readdirSync(root).length > 0)
    throw new Error('Staging folder must be new or empty: ' + root)
  return buildStaging(db, root, { hashes, onProgress: (done, total) => send('basket:progress', { done, total }) })
})
handle('basket:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
  return r.canceled ? null : r.filePaths[0]
})
handle('scan:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
  return r.canceled ? null : r.filePaths[0]
})

handle('export:csv', async (rows: { path: string; size: number; score: number; lastUsed: number; category: string }[]) => {
  const r = await dialog.showSaveDialog(win!, {
    title: 'Export list',
    defaultPath: 'age-scan-export.csv',
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  })
  if (r.canceled || !r.filePath) return null
  const cell = (v: string | number): string => {
    const s = String(v)
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const lines = ['path,size,stale_bytes,last_used,category']
  for (const x of rows)
    lines.push([x.path, x.size, Math.round(x.score), x.lastUsed ? new Date(x.lastUsed).toISOString() : '', x.category].map(cell).join(','))
  fs.writeFileSync(r.filePath, lines.join('\r\n') + '\r\n')
  return r.filePath
})

handle('settings:resetBaselines', () => {
  db.exec('DELETE FROM baselines')
  return true
})

// ---------------- thumbnails (cached; the original is read at most once) ----------------
async function thumbnail(p: string): Promise<string | null> {
  const key = hash53(p.toLowerCase()).toString(36)
  const file = path.join(thumbDir, key + '.jpg')
  if (fs.existsSync(file)) return 'data:image/jpeg;base64,' + fs.readFileSync(file).toString('base64')
  try {
    const img = await nativeImage.createThumbnailFromPath(p, { width: 320, height: 320 })
    if (img.isEmpty()) return null
    const jpg = img.toJPEG(80)
    fs.writeFileSync(file, jpg)
    db.prepare('INSERT INTO self_reads (path, read_at, reason) VALUES (?,?,?)').run(p, Date.now(), 'thumbnail')
    return 'data:image/jpeg;base64,' + jpg.toString('base64')
  } catch {
    return null
  }
}

// ---------------- window ----------------
function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    title: 'age-scan',
    backgroundColor: '#16181d',
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.setMenuBarVisibility(false)
  // never navigate away or open new windows from the renderer
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file://')) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(here, '../renderer/index.html'))
}

void app.whenReady().then(() => {
  const last = getSetting<number | null>(db, 'lastScan', null)
  const scans = listScans()
  const pick = scans.find((s) => s.id === last) ?? scans[0]
  if (pick) {
    try {
      index = ScanIndex.load(db, pick.id)
      index.compute(settings, filter)
    } catch (e) {
      console.error('could not load scan', e)
      index = null
    }
  }
  createWindow()
})

app.on('window-all-closed', () => {
  db.close()
  app.quit()
})
