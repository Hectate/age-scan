// Read-only Win32 directory enumeration via koffi.
// SAFETY: only enumeration functions are bound here. Never bind DeleteFile*, MoveFile*,
// RemoveDirectory*, SetFile* or similar (enforced by eslint + test/safety.test.ts).
import koffi from 'koffi'

const kernel32 = koffi.load('kernel32.dll')

const FILETIME = koffi.struct('AS_FILETIME', {
  dwLowDateTime: 'uint32',
  dwHighDateTime: 'uint32',
})

// registered with koffi by name ("AS_WIN32_FIND_DATAW") and referenced in the signatures below
export const WIN32_FIND_DATAW = koffi.struct('AS_WIN32_FIND_DATAW', {
  dwFileAttributes: 'uint32',
  ftCreationTime: FILETIME,
  ftLastAccessTime: FILETIME,
  ftLastWriteTime: FILETIME,
  nFileSizeHigh: 'uint32',
  nFileSizeLow: 'uint32',
  dwReserved0: 'uint32',
  dwReserved1: 'uint32',
  cFileName: koffi.array('char16', 260, 'String'),
  cAlternateFileName: koffi.array('char16', 14, 'String'),
})

const FindFirstFileExW = kernel32.func(
  'intptr_t __stdcall FindFirstFileExW(str16 lpFileName, int fInfoLevelId, _Out_ AS_WIN32_FIND_DATAW *lpFindFileData, int fSearchOp, void *lpSearchFilter, uint32 dwAdditionalFlags)',
)
const FindNextFileW = kernel32.func(
  'int __stdcall FindNextFileW(intptr_t hFindFile, _Out_ AS_WIN32_FIND_DATAW *lpFindFileData)',
)
const FindClose = kernel32.func('int __stdcall FindClose(intptr_t hFindFile)')
const GetLastError = kernel32.func('uint32 __stdcall GetLastError()')

const FindExInfoBasic = 1
const FindExSearchNameMatch = 0
const FIND_FIRST_EX_LARGE_FETCH = 2
const INVALID_HANDLE_VALUE = -1

export const ATTR = {
  READONLY: 0x1,
  HIDDEN: 0x2,
  SYSTEM: 0x4,
  DIRECTORY: 0x10,
  SPARSE: 0x200,
  REPARSE_POINT: 0x400,
  COMPRESSED: 0x800,
  OFFLINE: 0x1000,
  RECALL_ON_OPEN: 0x40000,
  RECALL_ON_DATA_ACCESS: 0x400000,
} as const

export const PLACEHOLDER_MASK = ATTR.OFFLINE | ATTR.RECALL_ON_OPEN | ATTR.RECALL_ON_DATA_ACCESS

export interface RawEntry {
  name: string
  attrs: number
  size: number
  /** unix ms */
  ctime: number
  atime: number
  mtime: number
}

interface FileTime {
  dwLowDateTime: number
  dwHighDateTime: number
}

const EPOCH_DIFF_MS = 11644473600000
function ftToMs(ft: FileTime): number {
  const ticks = ft.dwHighDateTime * 4294967296 + ft.dwLowDateTime
  if (ticks === 0) return 0
  return Math.floor(ticks / 10000) - EPOCH_DIFF_MS
}

/** Convert a normal path to an extended-length path so MAX_PATH does not apply. */
export function toLongPath(p: string): string {
  if (p.startsWith('\\\\?\\')) return p
  if (p.startsWith('\\\\')) return '\\\\?\\UNC\\' + p.slice(2)
  return '\\\\?\\' + p
}

export type ListResult = { ok: true; entries: RawEntry[] } | { ok: false; error: number }

/** List the immediate children of a directory (excluding . and ..). Never opens files. */
export function listDir(dir: string): ListResult {
  const base = dir.endsWith('\\') ? dir : dir + '\\'
  const data: Record<string, unknown> = {}
  const h = FindFirstFileExW(
    toLongPath(base) + '*',
    FindExInfoBasic,
    data,
    FindExSearchNameMatch,
    null,
    FIND_FIRST_EX_LARGE_FETCH,
  ) as number
  if (h === INVALID_HANDLE_VALUE) {
    return { ok: false, error: GetLastError() as number }
  }
  const entries: RawEntry[] = []
  try {
    let more = true
    while (more) {
      const name = data.cFileName as string
      if (name !== '.' && name !== '..') {
        entries.push({
          name,
          attrs: data.dwFileAttributes as number,
          size: (data.nFileSizeHigh as number) * 4294967296 + (data.nFileSizeLow as number),
          ctime: ftToMs(data.ftCreationTime as FileTime),
          atime: ftToMs(data.ftLastAccessTime as FileTime),
          mtime: ftToMs(data.ftLastWriteTime as FileTime),
        })
      }
      more = (FindNextFileW(h, data) as number) !== 0
    }
  } finally {
    FindClose(h)
  }
  return { ok: true, entries }
}
