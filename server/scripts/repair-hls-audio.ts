import { execFile } from 'node:child_process'
import { access, chmod, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { MediaState } from '@prisma/client'
import { env } from '../src/common/env'
import {
  analyzeHlsAudio,
  buildHlsAudioRepairArgs,
  isPathInside,
  parseHlsRepairArgs,
} from '../src/media/hls-audio'
import { publishDirectory, runProcess } from '../src/media/transcode.service'
import { PrismaService } from '../src/prisma/prisma.service'

const execFileAsync = promisify(execFile)
const PROBE_TIMEOUT_MS = 120_000
const REPAIR_TIMEOUT_MS = 30 * 60 * 1000
const FFPROBE_MAX_BUFFER = 64 * 1024 * 1024

interface FfprobeAudioOutput {
  streams?: Array<{ sample_rate?: string; channels?: number }>
  packets?: Array<{ pts?: number }>
}

async function directorySize(directory: string): Promise<bigint> {
  const entries = await readdir(directory, { withFileTypes: true })
  let total = 0n
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const fileStat = await stat(join(directory, entry.name))
    total += BigInt(fileStat.size)
  }
  return total
}

async function probeHlsAudio(masterPath: string) {
  const { stdout } = await execFileAsync(
    env.FFPROBE_PATH,
    [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=sample_rate,channels:packet=pts',
      '-of',
      'json',
      masterPath,
    ],
    { timeout: PROBE_TIMEOUT_MS, maxBuffer: FFPROBE_MAX_BUFFER, encoding: 'utf8' },
  )
  const parsed = JSON.parse(stdout) as FfprobeAudioOutput
  const stream = parsed.streams?.[0]
  const sampleRate = stream?.sample_rate ? Number(stream.sample_rate) : null
  const channels = typeof stream?.channels === 'number' ? stream.channels : null
  const packetPts = (parsed.packets ?? [])
    .map((packet) => packet.pts)
    .filter((pts): pts is number => typeof pts === 'number' && Number.isFinite(pts))
  return { sampleRate, channels, packetPts }
}

async function removeQuietly(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true }).catch(() => undefined)
}

async function main(): Promise<void> {
  const options = parseHlsRepairArgs(process.argv.slice(2))
  const mediaRoot = resolve(env.MEDIA_ROOT)
  const canonicalMediaRoot = await realpath(mediaRoot).catch(() => mediaRoot)
  const prisma = new PrismaService()
  await prisma.$connect()

  try {
    const rows = await prisma.mediaSource.findMany({
      where: {
        state: MediaState.READY,
        hlsPath: { not: null },
        ...(options.episodeId ? { episodeId: options.episodeId } : {}),
      },
      orderBy: { episodeId: 'asc' },
      select: { episodeId: true, hlsPath: true },
    })

    console.log(
      `[hls-audio-repair] ${options.dryRun ? 'dry run: ' : ''}scanning ${rows.length} HLS source(s)`,
    )

    let repaired = 0
    let skipped = 0
    let failed = 0
    let affected = 0
    for (const [index, row] of rows.entries()) {
      if (options.limit !== undefined && affected >= options.limit) break
      const prefix = `[hls-audio-repair] ${index + 1}/${rows.length} ${row.episodeId}`
      if (!row.hlsPath) continue
      const masterPath = resolve(mediaRoot, row.hlsPath)
      if (!isPathInside(mediaRoot, masterPath)) {
        console.error(`${prefix}: path escapes MEDIA_ROOT`)
        failed += 1
        continue
      }
      const realMasterPath = await realpath(masterPath).catch(() => masterPath)
      if (!isPathInside(canonicalMediaRoot, realMasterPath)) {
        console.error(`${prefix}: resolved path escapes MEDIA_ROOT`)
        failed += 1
        continue
      }

      let analysis
      try {
        analysis = analyzeHlsAudio(await probeHlsAudio(realMasterPath))
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        console.error(`${prefix}: probe failed: ${message}`)
        continue
      }
      if (!analysis.needsRepair) {
        skipped += 1
        continue
      }

      affected += 1
      console.log(`${prefix}: ${analysis.reasons.join('; ')}`)
      if (options.dryRun) continue

      const targetDir = dirname(realMasterPath)
      let tempDir: string | null = null
      try {
        tempDir = await mkdtemp(join(dirname(targetDir), `.${basename(targetDir)}-repair-`))
        await chmod(tempDir, 0o755)
        const tempMaster = join(tempDir, 'master.m3u8')
        await runProcess(
          env.FFMPEG_PATH,
          buildHlsAudioRepairArgs(realMasterPath, tempDir, tempMaster),
          REPAIR_TIMEOUT_MS,
        )
        await access(tempMaster)
        const repairedAnalysis = analyzeHlsAudio(await probeHlsAudio(tempMaster))
        if (repairedAnalysis.needsRepair) {
          throw new Error(`repaired output still invalid: ${repairedAnalysis.reasons.join('; ')}`)
        }
        await publishDirectory(tempDir, targetDir)
        tempDir = null
        const sizeBytes = await directorySize(targetDir)
        await prisma.mediaSource.update({
          where: { episodeId: row.episodeId },
          data: { sizeBytes },
        })
        repaired += 1
        console.log(`${prefix}: repaired`)
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        console.error(`${prefix}: repair failed: ${message}`)
      } finally {
        if (tempDir) await removeQuietly(tempDir)
      }
    }

    console.log(
      `[hls-audio-repair] done: ${repaired} repaired, ${skipped} skipped, ${failed} failed${options.dryRun ? ' (dry run)' : ''}`,
    )
    if (failed > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(`[hls-audio-repair] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
