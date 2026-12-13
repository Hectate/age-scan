# age-scan

A read-only disk usage tool for Windows. It scans a drive once and ranks files and folders by
**stale bytes**: how much space they take, weighted by how long they have gone unused. The results
are shown in an Explorer-style tree, together with installed programs, duplicate files and similar
photos and videos.

**age-scan cannot delete, move, rename or uninstall anything.** It shows what to look at; you do
the cleanup yourself in Explorer or Windows Settings.

## Running

```powershell
npm install
npm run dev        # development, with hot reload
npm run build      # production build into out/
npm run verify     # build + lint + typecheck + tests (incl. the safety audit)
npm run dist       # portable .exe in dist/
npm run scan -- C:\        # headless scan (CLI), writes to %APPDATA%\age-scan\age-scan.db
```

Run the app as administrator to include protected folders and the last-run times of programs
(read from `C:\Windows\Prefetch`).

## How ranking works

```
lastUsed(file)   = max(first-seen access time, modified time, last run from Prefetch)
staleness(days)  = 1 − e^(−days / τ)              τ = 180 days by default
stale bytes      = size × staleness × category weight
folder           = sum of its contents
```

Something used today scores 0. Something unused for τ days counts 63 % of its size; after 3τ,
95 %. Each item gets a category from path and extension rules, and the category sets its weight
and its suggested action:

| Category | Weight | Suggestion |
|---|---|---|
| Cache / temp | 1.0 | Delete |
| Dev artifacts (node_modules, .gradle, …) | 1.0 | Delete (regenerable) |
| Program / game | 0.9 | Uninstall (via Windows "Installed apps") |
| Download / installer | 0.9 | Delete |
| Other | 0.7 | Review |
| Media | 0.4 | Archive |
| Document | 0.3 | Archive |
| Windows-managed | 0 | Use Windows' own tools |

Weights stay between 0 and 1, so stale bytes never exceed the real size. τ, the weights and the date
source can be changed under Settings.

**First-seen access dates.** Previews, duplicate hashing, opening a photo or Explorer building
thumbnails all update a file's access date, even when you are only reviewing it. So by default
the ranking uses the access date from the **first** scan that saw the file. That date changes
only when the file is actually modified. Every read the app itself makes is also logged in the
`self_reads` table.

## Safety

- ESLint (`eslint.config.js`) makes it an error for app code to use any API that deletes, moves,
  renames, truncates or overwrites files, or to bind Win32 functions that do.
- `test/safety.test.ts` checks the same things on the source and on the built bundle in `out/`.
- Only `src/main/enrich/registry.ts` (`reg query`) and `src/main/dupes/ffmpeg.ts` (output to a pipe
  only) may start processes. Only `src/main/index.ts` (app data, exports) and
  `src/main/basket/basket.ts` (archive staging) may create files.
- The renderer runs sandboxed with context isolation and no Node access.

## Tracking progress

Tick **"I've dealt with this"** in the details panel when you have handled an item, whether you
deleted it, uninstalled it, archived it or decided to keep it. Marking an item doesn't change
anything on disk; it records the item's size at that moment.

- **Hide resolved** (in the filter bar, on by default) leaves resolved items out of sizes and
  rankings straight away, so folder totals show what is still left to do.
- **Progress tab:** each resolved item stays *pending* until a scan runs after you marked it. That
  scan shows it as **removed** (all of it freed), **reduced**, or **kept** (nothing freed). A
  resolved folder and items inside it count once.
- **Free-space history:** every scan records the drive's free space, so the Progress tab also
  shows the overall trend.

## Archive basket

Add files or folders to the basket, then build a staging folder. The staging folder mirrors the
original paths using **hardlinks**: second names for the same data, so it takes no extra space and
moves nothing. Point a torrent client at it. `manifest.csv` lists every file with a BLAKE3 hash,
so you can check the copies on the archive machine. After the transfer, delete the originals
and the staging folder yourself; the space is freed only when both are gone.

## Duplicates

- **Exact**: files are grouped by size, then by an xxh3 hash of their first and last 64 KB, then
  by a full BLAKE3 hash.
- **Same photo/video**: images are compared by perceptual hashes (pHash + dHash of a 32×32 Windows
  thumbnail) and videos by 10 frames sampled with the bundled ffmpeg. This catches resized and
  re-encoded copies. One copy is suggested to keep, preferring higher resolution, then lossless
  format, then camera EXIF, then earliest capture date.
- **Related / edited**: colour edits, filters, overlays and small crops. Crops of more than about
  10 % are usually not detected.

## Layout

```
src/main/scanner     Win32 FindFirstFileExW enumeration (koffi), scan worker
src/main/db          SQLite cache (node:sqlite)
src/main/index       in-memory index: ranking roll-ups, filters, tree queries
src/main/rank        categories + scoring (pure)
src/main/enrich      registry programs, Prefetch
src/main/dupes       exact + perceptual duplicate detection
src/main/basket      archive basket, manifest, hardlink staging
src/preload          the IPC bridge (the renderer's only API)
src/renderer         Vue 3 UI
```
