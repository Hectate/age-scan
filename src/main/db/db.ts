// SQLite cache using Node's built-in node:sqlite (works in Electron 45 / Node 24 with no native rebuild).
// This database is the ONLY persistent thing the app writes besides user-chosen exports and the
// archive staging hardlinks.
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 10000;
PRAGMA cache_size = -262144;
PRAGMA temp_store = MEMORY;
PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY,
  root TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  entry_count INTEGER DEFAULT 0,
  file_count INTEGER DEFAULT 0,
  dir_count INTEGER DEFAULT 0,
  total_bytes INTEGER DEFAULT 0,
  denied_count INTEGER DEFAULT 0,
  error TEXT
);

-- id = scan_id * 2^32 + idx. Children of a directory occupy a contiguous idx range.
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  scan_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  parent INTEGER NOT NULL,
  name TEXT NOT NULL,
  is_dir INTEGER NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  atime INTEGER NOT NULL,
  batime INTEGER NOT NULL,
  ctime INTEGER NOT NULL,
  attrs INTEGER NOT NULL,
  ext TEXT NOT NULL,
  cat INTEGER NOT NULL,
  flags INTEGER NOT NULL
);

-- Column arrays of a finished scan, for fast loading into memory.
CREATE TABLE IF NOT EXISTS scan_arrays (
  scan_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (scan_id, name)
);

-- First-seen access time per path (keyed by a 53-bit hash of the lowercase path).
CREATE TABLE IF NOT EXISTS baselines (
  path_hash INTEGER PRIMARY KEY,
  atime INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  size INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS annotations (
  path TEXT PRIMARY KEY,           -- lowercase full path
  status TEXT,                     -- 'keep' | 'reviewed' | NULL
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY,
  scan_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  publisher TEXT NOT NULL,
  version TEXT NOT NULL,
  install_location TEXT NOT NULL,
  install_date INTEGER,
  estimated_size INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS prefetch (
  scan_id INTEGER NOT NULL,
  exe TEXT NOT NULL,               -- lowercase exe file name
  last_run INTEGER NOT NULL,
  PRIMARY KEY (scan_id, exe)
);

-- Content hashes, reusable across scans while path/size/mtime are unchanged.
CREATE TABLE IF NOT EXISTS hashes (
  path TEXT PRIMARY KEY,           -- lowercase full path
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  partial TEXT,
  full TEXT,
  hashed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  kind TEXT NOT NULL,              -- 'image' | 'video'
  width INTEGER, height INTEGER, format TEXT, bitrate INTEGER, duration REAL,
  exif_camera TEXT, exif_date INTEGER,
  phash TEXT, dhash TEXT, frame_hashes TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS dup_groups (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,              -- 'exact' | 'same-image' | 'related'
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  wasted INTEGER NOT NULL,
  suggested_keep INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dup_members (
  group_id INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  path TEXT NOT NULL,              -- original-case full path
  PRIMARY KEY (group_id, ord)
);

-- Audit trail of every time the app itself read file contents.
CREATE TABLE IF NOT EXISTS self_reads (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS basket (
  path TEXT PRIMARY KEY,           -- original-case full path
  added_at INTEGER NOT NULL
);

-- Items the user marked as dealt with. Database rows only: marking never touches the file.
CREATE TABLE IF NOT EXISTS resolutions (
  path TEXT PRIMARY KEY,           -- lowercase full path
  display_path TEXT NOT NULL,      -- original-case full path
  resolved_at INTEGER NOT NULL,
  size_at_resolve INTEGER NOT NULL,
  files_at_resolve INTEGER NOT NULL,
  cat INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

export function openDb(file: string): Db {
  const db = new DatabaseSync(file)
  db.exec(SCHEMA)
  migrate(db)
  return db
}

/** Columns added after the first release; ALTER only when missing so existing databases keep working. */
function migrate(db: Db): void {
  const cols = new Set((db.prepare('PRAGMA table_info(scans)').all() as { name: string }[]).map((c) => c.name))
  if (!cols.has('free_bytes')) db.exec('ALTER TABLE scans ADD COLUMN free_bytes INTEGER')
  if (!cols.has('volume_bytes')) db.exec('ALTER TABLE scans ADD COLUMN volume_bytes INTEGER')
}

export const ID_STRIDE = 4294967296
export const entryId = (scanId: number, idx: number): number => scanId * ID_STRIDE + idx

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function getSetting<T>(db: Db, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

export function setSetting(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
}
