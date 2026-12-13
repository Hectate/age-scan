// Ranking: stale bytes = size × staleness(days idle) × category weight.

export const DAY_MS = 86_400_000

/** 0 for something used just now, approaching 1 as it goes unused for many τ. */
export function staleness(idleDays: number, tauDays: number): number {
  if (idleDays <= 0) return 0
  return 1 - Math.exp(-idleDays / Math.max(1, tauDays))
}

export function idleDays(lastUsed: number, now: number): number {
  if (!lastUsed) return 0
  return Math.max(0, (now - lastUsed) / DAY_MS)
}

export function fileScore(size: number, lastUsed: number, weight: number, tauDays: number, now: number): number {
  return size * staleness(idleDays(lastUsed, now), tauDays) * weight
}

/**
 * Picks the time used as "last used" for a file.
 * baseline: first-seen atime, so reads during review (ours, Explorer thumbnails, Photos) don't count.
 */
export function lastUsedOf(
  timeSource: 'baseline' | 'current' | 'mtime',
  mtime: number,
  atime: number,
  baselineAtime: number,
): number {
  if (timeSource === 'mtime') return mtime
  const a = timeSource === 'current' ? atime : baselineAtime || atime
  return Math.max(mtime, a)
}

/** cyrb53: fast 53-bit string hash, used to key per-path baselines compactly. */
export function hash53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}
