import type { BangumiClient, BangumiEpisode } from '../bangumi/bangumi.client'
import type { PrismaService } from '../prisma/prisma.service'
import { mapBangumiEpisodes } from './episode-mapping'

export interface EpisodeBackfillOptions {
  dryRun?: boolean
  limit?: number
}

export interface EpisodeBackfillSummary {
  processed: number
  updated: number
  replaced: number
  alreadyMapped: number
  unmatched: number
  failedAnime: number
  skippedNoBangumiId: number
  skippedNoLocalEpisodes: number
}

export interface EpisodeBackfillFailure {
  slug: string
  bangumiId: number
  message: string
}

export interface EpisodeBackfillResult {
  summary: EpisodeBackfillSummary
  failures: EpisodeBackfillFailure[]
}

export interface EpisodeBackfillDeps {
  prisma: PrismaService
  client: Pick<BangumiClient, 'getEpisodes'>
}

export interface EpisodeBackfillArgs {
  dryRun: boolean
  limit?: number
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) throw new Error('--limit requires a positive integer')
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('--limit must be a positive integer')
  }
  return value
}

export function parseEpisodeBackfillArgs(args: string[]): EpisodeBackfillArgs {
  let dryRun = false
  let limit: number | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--limit') {
      index += 1
      limit = parseLimit(args[index])
    } else if (arg.startsWith('--limit=')) {
      limit = parseLimit(arg.slice('--limit='.length))
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return limit === undefined ? { dryRun } : { dryRun, limit }
}

/**
 * Explicit one-time backfill for existing catalog rows. It only updates
 * Episode.bangumiEpisodeId and never creates episodes or changes other fields.
 */
export async function backfillBangumiEpisodes(
  deps: EpisodeBackfillDeps,
  options: EpisodeBackfillOptions = {},
): Promise<EpisodeBackfillResult> {
  const dryRun = options.dryRun ?? false
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    throw new Error('limit must be a positive integer')
  }

  const summary: EpisodeBackfillSummary = {
    processed: 0,
    updated: 0,
    replaced: 0,
    alreadyMapped: 0,
    unmatched: 0,
    failedAnime: 0,
    skippedNoBangumiId: 0,
    skippedNoLocalEpisodes: 0,
  }
  const failures: EpisodeBackfillFailure[] = []

  const [skippedNoBangumiId, skippedNoLocalEpisodes] = await Promise.all([
    deps.prisma.anime.count({ where: { bangumiId: null } }),
    deps.prisma.anime.count({
      where: { bangumiId: { not: null }, episodes: { none: {} } },
    }),
  ])
  summary.skippedNoBangumiId = skippedNoBangumiId
  summary.skippedNoLocalEpisodes = skippedNoLocalEpisodes

  const animeRows = await deps.prisma.anime.findMany({
    where: { bangumiId: { not: null }, episodes: { some: {} } },
    orderBy: { slug: 'asc' },
    ...(options.limit === undefined ? {} : { take: options.limit }),
    select: {
      id: true,
      slug: true,
      bangumiId: true,
      episodes: {
        select: { id: true, number: true, bangumiEpisodeId: true },
        orderBy: { number: 'asc' },
      },
    },
  })

  for (const anime of animeRows) {
    if (anime.bangumiId === null) continue
    summary.processed += 1
    const bangumiId = anime.bangumiId

    let fetched: BangumiEpisode[]
    try {
      fetched = await deps.client.getEpisodes(bangumiId)
    } catch (error) {
      summary.failedAnime += 1
      failures.push({
        slug: anime.slug,
        bangumiId,
        message: error instanceof Error ? error.message : String(error),
      })
      continue
    }

    const remoteByNumber = new Map<number, number | null>()
    for (const episode of mapBangumiEpisodes(fetched)) {
      remoteByNumber.set(episode.number, episode.bangumiEpisodeId)
    }

    const changes: Array<{
      id: string
      bangumiEpisodeId: number
      kind: 'updated' | 'replaced'
    }> = []
    let localUpdated = 0
    let localReplaced = 0
    let localAlreadyMapped = 0
    let localUnmatched = 0

    for (const episode of anime.episodes) {
      const matched = remoteByNumber.get(episode.number)
      if (matched === undefined || matched === null) {
        localUnmatched += 1
        continue
      }
      if (episode.bangumiEpisodeId === matched) {
        localAlreadyMapped += 1
        continue
      }
      if (episode.bangumiEpisodeId === null) {
        localUpdated += 1
        changes.push({ id: episode.id, bangumiEpisodeId: matched, kind: 'updated' })
      } else {
        localReplaced += 1
        changes.push({ id: episode.id, bangumiEpisodeId: matched, kind: 'replaced' })
      }
    }

    summary.alreadyMapped += localAlreadyMapped
    summary.unmatched += localUnmatched
    if (changes.length === 0) continue

    if (!dryRun) {
      try {
        await deps.prisma.$transaction(async (tx) => {
          for (const change of changes) {
            await tx.episode.update({
              where: { id: change.id },
              data: { bangumiEpisodeId: change.bangumiEpisodeId },
            })
          }
        })
      } catch (error) {
        summary.failedAnime += 1
        failures.push({
          slug: anime.slug,
          bangumiId,
          message: error instanceof Error ? error.message : String(error),
        })
        continue
      }
    }

    summary.updated += localUpdated
    summary.replaced += localReplaced
  }

  return { summary, failures }
}
