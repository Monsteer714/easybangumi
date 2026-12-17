import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const COVER_WIDTH = 565
export const COVER_HEIGHT = 800
export const COVER_RESIZE_TIMEOUT_MS = 30_000

interface NormalizeCoverOptions {
  ffmpegPath?: string
  timeoutMs?: number
}

function runFfmpeg(ffmpegPath: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error(`cover resize timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length >= 4_096) return
      stderr += chunk.toString().slice(0, 4_096 - stderr.length)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        resolve()
      } else {
        reject(
          new Error(
            `cover resize failed with exit code ${code ?? 'unknown'}${stderr ? `: ${stderr.trim()}` : ''}`,
          ),
        )
      }
    })
  })
}

async function convertCoverJpeg(
  input: Buffer,
  options: NormalizeCoverOptions,
  tempPrefix: string,
  outputName: string,
  buildArgs: (source: string, output: string) => string[],
): Promise<Buffer> {
  if (input.length === 0) throw new Error('cover image is empty')

  const directory = await mkdtemp(path.join(tmpdir(), tempPrefix))
  const source = path.join(directory, 'source')
  const output = path.join(directory, outputName)
  try {
    await writeFile(source, input)
    await runFfmpeg(
      options.ffmpegPath ?? process.env.FFMPEG_PATH ?? 'ffmpeg',
      buildArgs(source, output),
      options.timeoutMs ?? COVER_RESIZE_TIMEOUT_MS,
    )
    return await readFile(output)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Normalizes a downloaded cover to the catalog's fixed 565x800 JPEG size.
 * The image is scaled to fill the frame and center-cropped; input bytes are
 * written to a temporary directory so the caller only receives a complete
 * JPEG or an error.
 */
export function normalizeCoverJpeg(
  input: Buffer,
  options: NormalizeCoverOptions = {},
): Promise<Buffer> {
  return convertCoverJpeg(input, options, 'easybangumi-cover-', 'cover.jpg', (source, output) => [
    '-y',
    '-v',
    'error',
    '-i',
    source,
    '-vf',
    `scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop=${COVER_WIDTH}:${COVER_HEIGHT}`,
    '-frames:v',
    '1',
    '-pix_fmt',
    'yuvj444p',
    '-q:v',
    '3',
    output,
  ])
}

/**
 * Re-encodes a downloaded cover as a full-resolution JPEG without resizing or
 * cropping. The homepage banner uses this native-resolution derivative; small
 * cards keep using the fixed 565x800 catalog cover.
 */
export function normalizeBannerJpeg(
  input: Buffer,
  options: NormalizeCoverOptions = {},
): Promise<Buffer> {
  return convertCoverJpeg(input, options, 'easybangumi-banner-', 'banner.jpg', (source, output) => [
    '-y',
    '-v',
    'error',
    '-i',
    source,
    '-frames:v',
    '1',
    '-pix_fmt',
    'yuvj444p',
    '-q:v',
    '2',
    output,
  ])
}
