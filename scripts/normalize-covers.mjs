/**
 * Normalize catalog covers to 565x800 JPEG.
 *
 * Production imports already normalize covers when they are downloaded. This
 * script backfills covers written before that behavior existed.
 *
 * Usage:
 *   node scripts/normalize-covers.mjs
 *   node scripts/normalize-covers.mjs server/storage/covers
 *
 * Do not point this at web/public/covers: those tracked demo covers keep the
 * source Bangumi dimensions on purpose.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIDTH = 565
const HEIGHT = 800
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'
const args = process.argv.slice(2)
const directories =
  args.length > 0 ? args.map((entry) => path.resolve(ROOT, entry)) : [path.join(ROOT, 'server', 'storage', 'covers')]

const filter = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop=${WIDTH}:${HEIGHT}`

function dimensions(file) {
  const output = execFileSync(
    FFPROBE,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
  const parsed = JSON.parse(output)
  const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null
  if (!stream || typeof stream.width !== 'number' || typeof stream.height !== 'number') {
    throw new Error(`could not read image dimensions for ${file}`)
  }
  return { width: stream.width, height: stream.height }
}

let changed = 0
let skipped = 0
let failed = 0
for (const directory of directories) {
  if (!existsSync(directory)) {
    console.log(`skip ${path.relative(ROOT, directory)} (missing)`)
    continue
  }
  const files = readdirSync(directory)
    .filter((entry) => /\.(?:jpe?g)$/i.test(entry))
    .sort()
  const temporaryDirectory = path.join(directory, '.tmp')
  mkdirSync(temporaryDirectory, { recursive: true })
  for (const entry of files) {
    const file = path.join(directory, entry)
    const label = path.relative(ROOT, file)
    const temporary = path.join(
      temporaryDirectory,
      `.${entry}.${process.pid}.tmp.jpg`,
    )
    try {
      const size = dimensions(file)
      if (size.width === WIDTH && size.height === HEIGHT) {
        skipped += 1
        continue
      }
      try {
        execFileSync(
          FFMPEG,
          [
            '-y',
            '-v',
            'error',
            '-i',
            file,
            '-vf',
            filter,
            '-frames:v',
            '1',
            '-pix_fmt',
            'yuvj444p',
            '-q:v',
            '3',
            temporary,
          ],
          { stdio: ['ignore', 'ignore', 'inherit'], timeout: 120_000 },
        )
        renameSync(temporary, file)
      } finally {
        rmSync(temporary, { force: true })
      }
      changed += 1
      console.log(`${label}: ${size.width}x${size.height} -> ${WIDTH}x${HEIGHT}`)
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : String(error)
      console.error(`fail ${label}: ${message}`)
    }
  }
}

console.log(
  `done: ${changed} resized, ${skipped} already ${WIDTH}x${HEIGHT}, ${failed} failed`,
)
if (failed > 0) process.exitCode = 1
