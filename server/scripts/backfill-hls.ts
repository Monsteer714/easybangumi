import { isAbsolute, relative, resolve } from 'node:path'
import { MediaState } from '@prisma/client'
import { env } from '../src/common/env'
import { MediaService } from '../src/media/media.service'
import { FfmpegRunner, TranscodeService } from '../src/media/transcode.service'
import { PrismaService } from '../src/prisma/prisma.service'

function readLimit(): number | undefined {
  const args = process.argv.slice(2)
  const equalsArg = args.find((value) => value.startsWith('--limit='))
  let raw: string | undefined
  if (equalsArg) {
    raw = equalsArg.slice('--limit='.length)
  } else {
    const index = args.indexOf('--limit')
    if (index !== -1) raw = args[index + 1]
  }
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('--limit must be a positive integer')
  }
  return value
}

/**
 * One-time migration for media rows created before HLS-only output.
 *
 * Run this while the worker is idle. Failures keep the existing direct source
 * playable and can be retried by running the same command again.
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run')
  const limit = readLimit()
  const mediaRoot = resolve(env.MEDIA_ROOT)
  const prisma = new PrismaService()
  await prisma.$connect()
  const transcode = new TranscodeService(prisma, new MediaService(prisma), new FfmpegRunner())

  try {
    const sources = await prisma.mediaSource.findMany({
      where: {
        // A previous interrupted run can leave a direct-only row PROCESSING.
        // Include it so rerunning the migration can finish the job.
        state: { in: [MediaState.READY, MediaState.PROCESSING] },
        hlsPath: null,
        directPath: { not: null },
      },
      orderBy: { episodeId: 'asc' },
      take: limit,
      select: { episodeId: true, directPath: true },
    })

    console.log(
      `[hls-backfill] ${dryRun ? 'dry run: ' : ''}${sources.length} direct source(s) to process`,
    )

    let succeeded = 0
    let failed = 0
    for (const [index, source] of sources.entries()) {
      if (!source.directPath) continue
      const sourcePath = resolve(mediaRoot, source.directPath)
      const relativePath = relative(mediaRoot, sourcePath)
      if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
        console.error(
          `[hls-backfill] ${index + 1}/${sources.length} ${source.episodeId}: path escapes MEDIA_ROOT`,
        )
        failed += 1
        continue
      }

      console.log(
        `[hls-backfill] ${index + 1}/${sources.length} ${source.episodeId} <- ${source.directPath}`,
      )
      if (dryRun) continue

      try {
        const result = await transcode.transcodeEpisode({
          episodeId: source.episodeId,
          sourcePath,
          preserveSubtitleTracks: true,
        })
        console.log(`[hls-backfill] ${source.episodeId}: ${result.hlsPath}`)
        succeeded += 1
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        console.error(`[hls-backfill] ${source.episodeId}: ${message}`)
      }
    }

    console.log(
      `[hls-backfill] done: ${succeeded} succeeded, ${failed} failed, ${dryRun ? 'dry run' : 'direct source kept on failure'}`,
    )
    if (failed > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(`[hls-backfill] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
