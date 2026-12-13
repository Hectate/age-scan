// worker_thread entry: runs a scan with its own DB connection and posts progress messages.
import { parentPort, workerData } from 'node:worker_threads'
import { openDb } from '../db/db'
import { runScan } from './scan'

const { dbFile, root } = workerData as { dbFile: string; root: string }
const db = openDb(dbFile)
try {
  const res = runScan(db, { root, onProgress: (p) => parentPort?.postMessage({ type: 'progress', p }) })
  parentPort?.postMessage({ type: 'done', res })
} catch (e) {
  parentPort?.postMessage({ type: 'error', error: String((e as Error)?.stack ?? e) })
} finally {
  db.close()
}
