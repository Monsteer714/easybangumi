import path from 'node:path'
import { env } from '../src/common/env'
import { BangumiClient } from '../src/catalog/bangumi.client'
import { BangumiService } from '../src/catalog/bangumi.service'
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

function coverStem(coverPath: string | null, bangumiId: number): string {
  const base = coverPath ? path.basename(coverPath) : ''
  const stem = base.replace(/\.(?:jpe?g|png|webp)$/i, '')
  if (!stem || !/^[A-Za-z0-9._-]+$/.test(stem) || stem.includes('..')) return `bgm-${bangumiId}`
  return stem
}

/**
 * One-time backfill for existing catalog rows: downloads each Bangumi
 * subject's original cover and stores a native-resolution banner derivative.
 * New imports and Bangumi syncs write both variants automatically.
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run')
  const force = process.argv.includes('--force')
  const limit = readLimit()
  const mediaRoot = path.resolve(env.MEDIA_ROOT)
  const prisma = new PrismaService()
  await prisma.$connect()
  const service = new BangumiService(prisma, new BangumiClient(), { mediaRoot })

  try {
    const rows = await prisma.anime.findMany({
      where: {
        bangumiId: { not: null },
        ...(force ? {} : { bannerCoverPath: null }),
      },
      orderBy: { slug: 'asc' },
      take: limit,
      select: { id: true, slug: true, bangumiId: true, coverPath: true },
    })

    console.log(
      `[banner-covers] ${dryRun ? 'dry run: ' : ''}${rows.length} anime row(s) need a banner cover`,
    )

    let succeeded = 0
    let failed = 0
    for (const [index, row] of rows.entries()) {
      if (row.bangumiId === null) continue
      const stem = coverStem(row.coverPath, row.bangumiId)
      console.log(
        `[banner-covers] ${index + 1}/${rows.length} ${row.slug} (bangumi ${row.bangumiId}) -> ${stem}-banner.jpg`,
      )
      if (dryRun) continue

      try {
        const bannerCoverPath = await service.syncBannerCover(row.bangumiId, stem)
        if (!bannerCoverPath) throw new Error('banner cover could not be downloaded or processed')
        await prisma.anime.update({
          where: { id: row.id },
          data: { bannerCoverPath },
        })
        succeeded += 1
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        console.error(`[banner-covers] ${row.slug}: ${message}`)
      }
    }

    console.log(
      `[banner-covers] done: ${succeeded} succeeded, ${failed} failed, ${dryRun ? 'dry run' : 'banner paths updated'}`,
    )
    if (failed > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(`[banner-covers] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
