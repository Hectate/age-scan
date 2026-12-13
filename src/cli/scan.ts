// Headless scanner for testing: npm run scan -- <root> [--db path]
import { openDb } from '../main/db/db'
import { runScan } from '../main/scanner/scan'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const args = process.argv.slice(2)
const root = args.find((a) => !a.startsWith('--')) ?? 'C:\\'
const dbIdx = args.indexOf('--db')
const dbFile =
  dbIdx >= 0 ? args[dbIdx + 1] : path.join(process.env.APPDATA ?? os.homedir(), 'age-scan', 'age-scan.db')
fs.mkdirSync(path.dirname(dbFile), { recursive: true })

const db = openDb(dbFile)
const gb = (b: number): string => (b / 1e9).toFixed(2) + ' GB'
const res = runScan(db, {
  root,
  onProgress: (p) => {
    if (!p.done)
      process.stdout.write(
        `\r${p.files.toLocaleString()} files  ${p.dirs.toLocaleString()} dirs  ${gb(p.bytes)}  ${(p.elapsedMs / 1000).toFixed(0)}s   `,
      )
  },
})
process.stdout.write('\n')
console.log(
  `scan ${res.scanId}: ${res.entries.toLocaleString()} entries, ${res.files.toLocaleString()} files, ${gb(res.bytes)}, ${res.denied} denied dirs, ${(res.elapsedMs / 1000).toFixed(1)}s`,
)
console.log('db:', dbFile)
db.close()
