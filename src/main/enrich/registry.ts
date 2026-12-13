// Read-only registry access through `reg query`.
// SAFETY: this is one of the two whitelisted child_process users. It only ever runs `reg query`.
import { execFileSync } from 'node:child_process'

export interface RegKey {
  key: string
  values: Record<string, { type: string; data: string }>
}

const VALUE_RE = /^ {4}(.+?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/

export function regQueryRecursive(key: string): RegKey[] {
  if (!/^HK(LM|CU)\\[\w\\ .()-]+$/i.test(key)) throw new Error('refusing unexpected registry key: ' + key)
  let out: string
  try {
    out = execFileSync('reg', ['query', key, '/s'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return []
  }
  return parseRegOutput(out)
}

export function parseRegOutput(out: string): RegKey[] {
  const keys: RegKey[] = []
  let cur: RegKey | null = null
  for (const raw of out.split(/\r?\n/)) {
    if (raw.startsWith('HKEY_')) {
      cur = { key: raw.trim(), values: {} }
      keys.push(cur)
      continue
    }
    if (!cur) continue
    const m = VALUE_RE.exec(raw)
    if (m) cur.values[m[1]] = { type: m[2], data: (m[3] ?? '').trim() }
  }
  return keys
}
