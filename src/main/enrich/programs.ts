// Installed programs (registry Uninstall keys) and last-run times (Prefetch).
// Read-only: uninstall strings are deliberately never stored or executed.
import { regQueryRecursive, type RegKey } from './registry'
import { listDir } from '../scanner/win32'

export interface RegProgram {
  name: string
  publisher: string
  version: string
  installLocation: string
  installDate: number | null
  estimatedSize: number
}

const UNINSTALL_KEYS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
]

export function normalizeDir(p: string): string {
  let s = p.trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\')
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1)
  return s
}

function dirFromIcon(icon: string): string {
  const s = icon.replace(/,\s*-?\d+$/, '').replace(/^"+|"+$/g, '')
  const i = s.lastIndexOf('\\')
  return i > 2 ? s.slice(0, i) : ''
}

const BAD_LOCATIONS = /^[a-z]:\\(windows|programdata\\package cache)?$|^[a-z]:\\windows\\|\\installer$/i

function parseDate(s: string | undefined): number | null {
  if (!s || !/^\d{8}$/.test(s)) return null
  const t = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))
  return Number.isFinite(t) ? t : null
}

export function programsFromKeys(keys: RegKey[]): RegProgram[] {
  const out: RegProgram[] = []
  for (const k of keys) {
    const v = k.values
    const name = v.DisplayName?.data
    if (!name) continue
    if (v.SystemComponent?.data === '0x1') continue
    if (v.ParentKeyName?.data) continue // updates/patches
    let loc = normalizeDir(v.InstallLocation?.data ?? '')
    if (!loc && v.DisplayIcon?.data) loc = normalizeDir(dirFromIcon(v.DisplayIcon.data))
    if (loc && BAD_LOCATIONS.test(loc)) loc = ''
    const est = v.EstimatedSize?.data ? parseInt(v.EstimatedSize.data, 16) * 1024 : 0
    out.push({
      name,
      publisher: v.Publisher?.data ?? '',
      version: v.DisplayVersion?.data ?? '',
      installLocation: loc,
      installDate: parseDate(v.InstallDate?.data),
      estimatedSize: Number.isFinite(est) ? est : 0,
    })
  }
  // de-duplicate (same program listed in several hives)
  const seen = new Set<string>()
  return out.filter((p) => {
    const key = (p.name + '|' + p.installLocation).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function readInstalledPrograms(): RegProgram[] {
  const keys: RegKey[] = []
  for (const k of UNINSTALL_KEYS) keys.push(...regQueryRecursive(k))
  return programsFromKeys(keys)
}

/**
 * Prefetch: C:\Windows\Prefetch\NAME.EXE-HASH.pf, its mtime is the last time the exe ran.
 * Readable only as administrator; returns null when denied.
 */
export function readPrefetch(windowsDir = 'C:\\Windows'): Map<string, number> | null {
  const r = listDir(windowsDir + '\\Prefetch')
  if (!r.ok) return null
  const map = new Map<string, number>()
  for (const e of r.entries) {
    const m = /^(.+\.exe)-[0-9a-f]{8}\.pf$/i.exec(e.name)
    if (!m) continue
    const exe = m[1].toLowerCase()
    map.set(exe, Math.max(map.get(exe) ?? 0, e.mtime))
  }
  return map
}
