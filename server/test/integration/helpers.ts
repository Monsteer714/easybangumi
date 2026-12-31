import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { vi } from 'vitest'
import type { JobsPort, RssSyncJobInfo } from '../../src/jobs/contracts'
import { PrismaService } from '../../src/prisma/prisma.service'

export function unique(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

export async function createPrisma(): Promise<PrismaService> {
  const prisma = new PrismaService()
  await prisma.$connect()
  return prisma
}

export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `
  if (rows.length === 0) return
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ')
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`)
}

export async function createUser(
  prisma: PrismaService,
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {},
) {
  return prisma.user.create({
    data: {
      username: unique('user'),
      name: 'Test User',
      passwordHash: 'not-used-in-integration-tests',
      ...overrides,
    },
  })
}

export async function createAnime(
  prisma: PrismaService,
  overrides: Partial<Prisma.AnimeUncheckedCreateInput> = {},
) {
  return prisma.anime.create({
    data: {
      slug: unique('anime'),
      titleCn: 'Test Anime',
      titleJa: 'テストアニメ',
      ...overrides,
    },
  })
}

export async function createEpisode(
  prisma: PrismaService,
  overrides: Partial<Prisma.EpisodeUncheckedCreateInput> & { animeId: string },
) {
  return prisma.episode.create({
    data: {
      number: 1,
      ...overrides,
    },
  })
}

export async function createFeed(
  prisma: PrismaService,
  overrides: Partial<Prisma.RssFeedUncheckedCreateInput> = {},
) {
  return prisma.rssFeed.create({
    data: {
      name: 'Test Feed',
      url: `https://example.com/${unique('feed')}.xml`,
      ...overrides,
    },
  })
}

export async function createRssItem(
  prisma: PrismaService,
  overrides: Partial<Prisma.RssItemUncheckedCreateInput> & { feedId: string },
) {
  return prisma.rssItem.create({
    data: {
      title: 'Test release',
      enclosureUrl: `https://example.com/${unique('release')}.torrent`,
      ...overrides,
    },
  })
}

export async function createTask(
  prisma: PrismaService,
  overrides: Partial<Prisma.DownloadTaskUncheckedCreateInput> = {},
) {
  return prisma.downloadTask.create({
    data: {
      title: 'Test download task',
      ...overrides,
    },
  })
}

export async function createSession(
  prisma: PrismaService,
  userId: string,
  overrides: Partial<Prisma.SessionUncheckedCreateInput> = {},
) {
  return prisma.session.create({
    data: {
      userId,
      tokenHash: unique('token'),
      expiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    },
  })
}

export function fakeJobs() {
  return {
    enqueueAcquire: vi.fn(async (_taskId: string): Promise<void> => undefined),
    enqueueTranscode: vi.fn(
      async (_taskId: string, _episodeId: string, _sourcePath: string): Promise<void> => undefined,
    ),
    enqueueRssSync: vi.fn(
      async (_feedId?: string, _limit?: number): Promise<string> => 'rss-sync-test',
    ),
    enqueueBangumiSync: vi.fn(async (_outboxId: number): Promise<void> => undefined),
    getRssSyncJob: vi.fn(async (_jobId: string): Promise<RssSyncJobInfo | null> => null),
    cancelTask: vi.fn(async (_taskId: string): Promise<void> => undefined),
    clearTaskCancellation: vi.fn(async (_taskId: string): Promise<void> => undefined),
    isTaskCancelled: vi.fn(async (_taskId: string): Promise<boolean> => false),
    getCancelledTaskIds: vi.fn(
      async (_taskIds: string[]): Promise<Set<string>> => new Set<string>(),
    ),
  } satisfies JobsPort
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

export async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const startedAt = Date.now()
  for (;;) {
    if (await check()) return
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
