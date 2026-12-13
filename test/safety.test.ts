// Safety audit: the app must never be able to delete, move, rename, truncate or overwrite files.
// Checks the source tree and, when present, the built bundle in out/ (run `npm run build` first,
// or use `npm run verify` which does both).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')

function walk(dir: string, exts: RegExp): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p, exts))
    else if (exts.test(e.name)) out.push(p)
  }
  return out
}

// method calls that remove/move/overwrite files
const REMOVAL_CALL =
  /\b(unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|truncate|truncateSync|ftruncate|ftruncateSync|copyFile|copyFileSync|cpSync|trashItem|moveItemToTrash|openPath|utimes|utimesSync)\s*\(/
const PROMISE_RM = /\.rm\s*\(/
const WIN32_WRITE = /\b(DeleteFile\w*|MoveFile\w*|RemoveDirectory\w*|SetFileTime|SetFileAttributes\w*|SetEndOfFile|ReplaceFile\w*|CopyFile\w*|CreateHardLink\w*)\b/
const SPAWN = /(from\s+['"](node:)?child_process['"]|require\(\s*['"](node:)?child_process['"])/
const SPAWN_ALLOWED = ['src/main/enrich/registry.ts', 'src/main/dupes/ffmpeg.ts']
const WRITE_CALL = /\b(writeFileSync|writeFile|appendFile|appendFileSync|createWriteStream|linkSync|symlinkSync|mkdirSync)\s*\(/
const WRITE_ALLOWED = ['src/main/index.ts', 'src/main/basket/basket.ts', 'src/cli/scan.ts']

const rel = (p: string): string => path.relative(ROOT, p).replace(/\\/g, '/')
/** source without comments, so comments that *name* banned APIs don't count */
const code = (f: string): string =>
  fs
    .readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1')

describe('source audit', () => {
  const files = walk(path.join(ROOT, 'src'), /\.(ts|vue)$/)

  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it.each(files.map((f) => [rel(f), f]))('%s has no removal APIs', (_r, f) => {
    const src = code(f)
    expect(src).not.toMatch(REMOVAL_CALL)
    expect(src).not.toMatch(PROMISE_RM)
    expect(src).not.toMatch(WIN32_WRITE)
  })

  it('only whitelisted modules spawn processes', () => {
    const offenders = files.filter((f) => SPAWN.test(code(f)) && !SPAWN_ALLOWED.includes(rel(f)))
    expect(offenders.map(rel)).toEqual([])
  })

  it('only whitelisted modules write files', () => {
    const offenders = files.filter((f) => WRITE_CALL.test(code(f)) && !WRITE_ALLOWED.includes(rel(f)))
    expect(offenders.map(rel)).toEqual([])
  })

  it('registry access only runs "reg query"', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/main/enrich/registry.ts'), 'utf8')
    const calls = src.match(/execFileSync\([^)]*\)/gs) ?? []
    expect(calls.length).toBe(1)
    expect(calls[0]).toMatch(/'reg',\s*\['query'/)
  })

  it('the renderer cannot reach Node', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
    expect(main).toMatch(/contextIsolation:\s*true/)
    expect(main).toMatch(/nodeIntegration:\s*false/)
    expect(main).toMatch(/sandbox:\s*true/)
  })
})

describe('bundle audit (out/)', () => {
  const bundles = [...walk(path.join(ROOT, 'out', 'main'), /\.js$/), ...walk(path.join(ROOT, 'out', 'preload'), /\.c?js$/)]
  it.runIf(bundles.length > 0).each(bundles.map((f) => [rel(f), f]))('%s has no removal APIs', (_r, f) => {
    const src = code(f)
    expect(src).not.toMatch(REMOVAL_CALL)
    expect(src).not.toMatch(PROMISE_RM)
    expect(src).not.toMatch(WIN32_WRITE)
  })
  it.runIf(bundles.length === 0)('is skipped: run `npm run build` first (npm run verify does both)', () => {})
})
