// worker_thread entry for exact-duplicate detection.
import { parentPort, workerData } from 'node:worker_threads'
import { openDb } from '../db/db'
import { findDuplicates } from './dupes'

const { dbFile, minSize, includePrograms } = workerData as { dbFile: string; minSize: number; includePrograms: boolean }
const db = openDb(dbFile)
findDuplicates(db, { minSize, includePrograms, onProgress: (p) => parentPort?.postMessage({ type: 'progress', p }) })
  .then((groups) => parentPort?.postMessage({ type: 'done', groups }))
  .catch((e) => parentPort?.postMessage({ type: 'error', error: String((e as Error)?.stack ?? e) }))
  .finally(() => db.close())
