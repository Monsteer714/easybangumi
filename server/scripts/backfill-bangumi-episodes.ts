import { env } from '../src/common/env'
import { RedisBangumiRateLimiter } from '../src/bangumi/bangumi-rate-limiter'
import { createBangumiClient, createBangumiOAuthConfig } from '../src/bangumi/bangumi.module'
import { backfillBangumiEpisodes, parseEpisodeBackfillArgs } from '../src/catalog/episode-backfill'
import { PrismaService } from '../src/prisma/prisma.service'

async function main(): Promise<void> {
  const args = parseEpisodeBackfillArgs(process.argv.slice(2))
  const prisma = new PrismaService()
  const rateLimiter = new RedisBangumiRateLimiter({ redisUrl: env.REDIS_URL })
  const client = createBangumiClient(rateLimiter, createBangumiOAuthConfig())

  try {
    await prisma.$connect()
    const result = await backfillBangumiEpisodes({ prisma, client }, args)
    for (const failure of result.failures) {
      console.error(
        `[episode-backfill] ${failure.slug} (bangumi ${failure.bangumiId}): ${failure.message}`,
      )
    }
    const { summary } = result
    console.log(
      `[episode-backfill] ${args.dryRun ? 'dry run: ' : ''}processed=${summary.processed} updated=${summary.updated} replaced=${summary.replaced} alreadyMapped=${summary.alreadyMapped} unmatched=${summary.unmatched} failedAnime=${summary.failedAnime} skippedNoBangumiId=${summary.skippedNoBangumiId} skippedNoLocalEpisodes=${summary.skippedNoLocalEpisodes}`,
    )
    if (summary.failedAnime > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
    await rateLimiter.onModuleDestroy()
  }
}

void main().catch((error: unknown) => {
  console.error(`[episode-backfill] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
