// Path / extension rules that assign a category to each entry.
// Pure functions: no I/O, so they are unit-testable.
import type { Category } from '../../shared/types'

export const CAT_INDEX: Record<Category, number> = {
  other: 0,
  system: 1,
  cache: 2,
  dev: 3,
  program: 4,
  game: 5,
  download: 6,
  media: 7,
  document: 8,
}
export const CAT_BY_INDEX: Category[] = [
  'other',
  'system',
  'cache',
  'dev',
  'program',
  'game',
  'download',
  'media',
  'document',
]

/** Categories that are inherited unchanged by every file below them. */
const STRONG = new Set<Category>(['system', 'cache', 'dev', 'program', 'game'])

export const MEDIA_EXTS = new Set(
  (
    'jpg jpeg png gif bmp tif tiff webp heic heif avif raw cr2 cr3 nef arw dng orf rw2 raf psd xcf svg ico ' +
    'mp4 mkv mov avi wmv m4v mpg mpeg webm flv 3gp mts m2ts ts vob ' +
    'mp3 wav flac aac ogg m4a wma opus aiff alac mid midi'
  ).split(' '),
)
export const IMAGE_EXTS = new Set(
  'jpg jpeg png gif bmp tif tiff webp heic heif avif raw cr2 cr3 nef arw dng orf rw2 raf psd'.split(' '),
)
export const VIDEO_EXTS = new Set('mp4 mkv mov avi wmv m4v mpg mpeg webm flv 3gp mts m2ts ts vob'.split(' '))

export const DOC_EXTS = new Set(
  (
    'pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt md csv epub mobi pages numbers key ' +
    'blend fbx obj stl max ma mb c4d skp dwg dxf ai indd'
  ).split(' '),
)
export const INSTALLER_EXTS = new Set('iso img msi msix appx exe zip 7z rar tar gz tgz bz2 xz cab dmg vhd vhdx'.split(' '))

const CACHE_DIR_NAMES = new Set([
  'cache',
  'caches',
  'cache2',
  'code cache',
  'gpucache',
  'shadercache',
  'dxcache',
  'glcache',
  'nv_cache',
  'temp',
  'tmp',
  'crashdumps',
  'crashpad',
  'crash reports',
  'logs',
  '$recycle.bin',
  'inetcache',
  'npm-cache',
  '.cache',
  'service worker',
  'd3dscache',
])

const DEV_DIR_NAMES = new Set([
  'node_modules',
  '__pycache__',
  '.gradle',
  '.venv',
  'venv',
  '.tox',
  '.next',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.pytest_cache',
  '.mypy_cache',
])

const SYSTEM_TOP = new Set([
  'windows',
  'system volume information',
  'windows.old',
  'recovery',
  '$windows.~bt',
  '$windows.~ws',
  '$winreagent',
  '$sysreset',
  'config.msi',
  'msocache',
  'perflogs',
])

const SYSTEM_ROOT_FILES = new Set(['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp', 'dumpstack.log'])

const GAME_DIR_NAMES = new Set(['steamapps', 'steamlibrary', 'epic games', 'xboxgames', 'gog games', 'riot games', 'ea games'])

export interface DirContext {
  /** full lowercase path, backslash separated, no trailing slash (except drive root "c:\\") */
  pathLower: string
  /** lowercase directory name */
  nameLower: string
  /** depth below the drive root: 0 for "c:\\", 1 for "c:\\windows" */
  depth: number
  parent: Category
  /** lowercase install locations from the registry, no trailing slash */
  programDirs?: Set<string>
}

export function categorizeDir(c: DirContext): Category {
  const { pathLower: p, nameLower: n, parent } = c

  if (parent === 'system') {
    // Windows\Temp is safe to clean; everything else under Windows stays system.
    if (p.endsWith('\\windows\\temp') && c.depth === 2) return 'cache'
    return 'system'
  }
  if (c.depth === 1 && SYSTEM_TOP.has(n)) return 'system'
  if (c.depth === 2 && p.endsWith('\\programdata\\microsoft')) return 'system'
  if (n === 'windowsapps' && c.depth <= 3) return 'program'

  if (DEV_DIR_NAMES.has(n)) return 'dev'
  if (p.endsWith('\\.nuget\\packages') || p.endsWith('\\.m2\\repository') || p.endsWith('\\.cargo\\registry'))
    return 'dev'
  if (parent === 'dev') return 'dev'

  if (CACHE_DIR_NAMES.has(n)) return 'cache'
  if (parent === 'cache') return 'cache'

  if (GAME_DIR_NAMES.has(n)) return 'game'
  if (p.endsWith('\\gog galaxy\\games')) return 'game'
  if (parent === 'game') return 'game'

  if (c.programDirs?.has(p)) return 'program'
  if (c.depth === 1 && (n === 'program files' || n === 'program files (x86)')) return 'program'
  if (p.endsWith('\\appdata\\local\\programs')) return 'program'
  if (parent === 'program') return 'program'

  if (n === 'downloads' && p.includes('\\users\\')) return 'download'
  return parent
}

export function extOf(nameLower: string): string {
  const dot = nameLower.lastIndexOf('.')
  if (dot <= 0 || dot === nameLower.length - 1) return ''
  const ext = nameLower.slice(dot + 1)
  return ext.length > 12 ? '' : ext
}

export function categorizeFile(nameLower: string, ext: string, parent: Category, depth: number): Category {
  if (STRONG.has(parent)) return parent
  if (depth === 1 && SYSTEM_ROOT_FILES.has(nameLower)) return 'system'
  if (MEDIA_EXTS.has(ext)) return 'media'
  if (DOC_EXTS.has(ext)) return 'document'
  if (INSTALLER_EXTS.has(ext)) return 'download'
  if (ext === 'tmp' || ext === 'dmp' || ext === 'log' || ext === 'etl') return 'cache'
  return parent
}

/** Hints shown in the details panel for Windows-managed items. */
export function tipsFor(pathLower: string): string[] {
  const tips: string[] = []
  const name = pathLower.slice(pathLower.lastIndexOf('\\') + 1)
  if (name === 'hiberfil.sys')
    tips.push(
      'Hibernation file. "powercfg /hibernate off" (admin) removes it. It also blocks Shrink Volume, so turning it off temporarily helps when making the Linux partition.',
    )
  if (name === 'pagefile.sys')
    tips.push(
      'Page file. It is managed in System > Advanced > Performance > Virtual memory. It can block Shrink Volume; temporarily disabling it and rebooting lets Windows shrink further.',
    )
  if (name === 'windows.old') tips.push('Previous Windows install. Remove it with Settings > System > Storage > Temporary files.')
  if (name === 'winsxs')
    tips.push(
      'Component store. Its size is inflated by hardlinks. Clean it with "Dism /Online /Cleanup-Image /StartComponentCleanup" instead of deleting anything.',
    )
  if (name === 'system volume information')
    tips.push('Holds System Restore points. Limit or delete them in System Properties > System Protection. They also block Shrink Volume.')
  if (name === 'softwaredistribution' || pathLower.includes('\\softwaredistribution\\'))
    tips.push('Windows Update cache. Clean with Settings > System > Storage > Temporary files.')
  if (name === '$recycle.bin') tips.push('Recycle Bin. Empty it from the desktop.')
  if (pathLower.endsWith('\\windows\\installer'))
    tips.push('Installer cache. Do not delete files here manually; uninstalling programs shrinks it.')
  return tips
}
