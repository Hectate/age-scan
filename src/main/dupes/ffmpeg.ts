// ffmpeg / ffprobe wrapper.
// SAFETY: this is one of the two whitelisted child_process users. Every argument list is built here,
// ffmpeg output always goes to a pipe (stdout), never to a file, and "-y" (overwrite) is never passed.
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'

const nodeRequire = createRequire(import.meta.url)

function unpacked(p: string): string {
  // inside a packaged app the binaries live in app.asar.unpacked
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
}

export function ffmpegPath(): string | null {
  try {
    const p = unpacked(nodeRequire('ffmpeg-static') as string)
    return fs.existsSync(p) ? p : null
  } catch {
    return null
  }
}
export function ffprobePath(): string | null {
  try {
    const p = unpacked((nodeRequire('ffprobe-static') as { path: string }).path)
    return fs.existsSync(p) ? p : null
  } catch {
    return null
  }
}

export function ffprobeArgs(input: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-i', input]
}

/** Decode one frame at `seconds`, scaled to 32x32 gray, as raw bytes on stdout. */
export function frameArgs(input: string, seconds: number): string[] {
  return [
    '-nostdin',
    '-v', 'error',
    '-ss', seconds.toFixed(2),
    '-i', input,
    '-frames:v', '1',
    '-vf', 'scale=32:32:flags=area,format=gray',
    '-f', 'rawvideo',
    'pipe:1',
  ]
}

/** Throws unless an ffmpeg argument list writes only to stdout. */
export function assertPipeOnly(args: string[]): void {
  if (args[args.length - 1] !== 'pipe:1') throw new Error('ffmpeg output must be pipe:1')
  if (args.includes('-y')) throw new Error('ffmpeg -y is not allowed')
  // every non-option positional argument other than the final pipe must be the value of an option
  const valued = new Set(['-v', '-ss', '-i', '-frames:v', '-vf', '-f'])
  for (let i = 0; i < args.length - 1; i++) {
    const a = args[i]
    if (a.startsWith('-')) {
      if (valued.has(a)) i++
      continue
    }
    throw new Error('unexpected positional ffmpeg argument (possible output file): ' + a)
  }
}

function run(bin: string, args: string[], encoding: 'buffer' | 'utf8'): Promise<Buffer | string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { encoding: encoding === 'buffer' ? 'buffer' : 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 60000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer | string)),
    )
  })
}

export interface ProbeInfo {
  duration: number
  width: number
  height: number
  bitrate: number
  codec: string
}

export async function probe(input: string): Promise<ProbeInfo | null> {
  const bin = ffprobePath()
  if (!bin) return null
  const out = (await run(bin, ffprobeArgs(input), 'utf8')) as string
  const j = JSON.parse(out) as {
    format?: { duration?: string; bit_rate?: string }
    streams?: { codec_type?: string; width?: number; height?: number; codec_name?: string }[]
  }
  const v = j.streams?.find((s) => s.codec_type === 'video')
  if (!v) return null
  return {
    duration: parseFloat(j.format?.duration ?? '0') || 0,
    width: v.width ?? 0,
    height: v.height ?? 0,
    bitrate: parseInt(j.format?.bit_rate ?? '0', 10) || 0,
    codec: v.codec_name ?? '',
  }
}

export async function grabGrayFrame(input: string, seconds: number): Promise<Uint8Array | null> {
  const bin = ffmpegPath()
  if (!bin) return null
  const args = frameArgs(input, seconds)
  assertPipeOnly(args)
  const out = (await run(bin, args, 'buffer')) as Buffer
  return out.length >= 1024 ? new Uint8Array(out.buffer, out.byteOffset, 1024) : null
}
