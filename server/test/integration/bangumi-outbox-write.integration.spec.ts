import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { LibraryService } from '../../src/library/library.service'
import type { PrismaService } from '../../src/prisma/prisma.service'
import { createAnime, createEpisode, createPrisma, createUser, resetDatabase } from './helpers'

let prisma: PrismaService
let service: LibraryService

const date = (iso: string): Date => new Date(iso)

async function createLinkedUser(options: { status?: 'ACTIVE' | 'NEEDS_REAUTH' } = {}) {
  const user = await createUser(prisma)
  const account = await prisma.bangumiAccount.create({
    data: {
      userId: user.id,
      bangumiUserId: 7001,
      username: 'linked-user',
      accessTokenCiphertext: 'v1:ciphertext',
      status: options.status ?? 'ACTIVE',
    },
  })
  return { user, account }
}

beforeAll(async () => {
  prisma = await createPrisma()
  service = new LibraryService(prisma)
})

beforeEach(async () => {
  await resetDatabase(prisma)
})

afterAll(async () => {
  await prisma?.$disconnect()
})

describe('Bangumi outbox write transactions', () => {
  it('persists only WatchProgress when an anime is not followed', async () => {
    const { user, account } = await createLinkedUser({ status: 'NEEDS_REAUTH' })
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id })

    await service.updateProgress(user.id, episode.id, {
      positionSec: 1440,
      durationSec: 1440,
      completed: true,
      clientUpdatedAt: date('2026-01-02T00:00:00Z'),
    })

    expect(await prisma.libraryEntry.findMany({ where: { userId: user.id } })).toHaveLength(0)
    expect(
      await prisma.bangumiSyncOutbox.findMany({ where: { accountId: account.id } }),
    ).toHaveLength(0)
    await expect(
      prisma.watchProgress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
      }),
    ).resolves.toMatchObject({ completed: true })
  })

  it('promotes WISH, queues status before episode once, and ignores repeat/stale completion', async () => {
    const { user, account } = await createLinkedUser()
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id })
    await prisma.libraryEntry.create({
      data: { userId: user.id, animeId: anime.id, status: 'WISH' },
    })

    await service.updateProgress(user.id, episode.id, {
      positionSec: 1440,
      durationSec: 1440,
      completed: true,
      clientUpdatedAt: date('2026-01-02T00:00:00Z'),
    })

    const entry = await prisma.libraryEntry.findUniqueOrThrow({
      where: { userId_animeId: { userId: user.id, animeId: anime.id } },
    })
    expect(entry.status).toBe('WATCHING')
    const outbox = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id },
      orderBy: { seq: 'asc' },
    })
    expect(outbox.map((row) => row.kind)).toEqual(['COLLECTION_STATUS', 'EPISODE_WATCHED'])
    expect(outbox[0]).toMatchObject({
      animeId: anime.id,
      status: 'WATCHING',
      state: 'PENDING',
    })
    expect(outbox[1]).toMatchObject({
      animeId: anime.id,
      episodeId: episode.id,
      state: 'PENDING',
    })

    await service.updateProgress(user.id, episode.id, {
      positionSec: 1300,
      durationSec: 1440,
      completed: true,
      clientUpdatedAt: date('2026-01-03T00:00:00Z'),
    })
    await service.updateProgress(user.id, episode.id, {
      positionSec: 1440,
      durationSec: 1440,
      completed: true,
      clientUpdatedAt: date('2026-01-01T00:00:00Z'),
    })
    expect(await prisma.bangumiSyncOutbox.count({ where: { accountId: account.id } })).toBe(2)
    await expect(
      prisma.watchProgress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
      }),
    ).resolves.toMatchObject({ positionSec: 1300 })
  })

  it('new follow backfills only completed episodes even for NEEDS_REAUTH accounts', async () => {
    const { user, account } = await createLinkedUser({ status: 'NEEDS_REAUTH' })
    const anime = await createAnime(prisma)
    const ep1 = await createEpisode(prisma, { animeId: anime.id, number: 1 })
    const ep2 = await createEpisode(prisma, { animeId: anime.id, number: 2 })
    const ep3 = await createEpisode(prisma, { animeId: anime.id, number: 3 })
    await prisma.watchProgress.createMany({
      data: [
        {
          userId: user.id,
          episodeId: ep1.id,
          positionSec: 1440,
          durationSec: 1440,
          completed: true,
        },
        {
          userId: user.id,
          episodeId: ep2.id,
          positionSec: 900,
          durationSec: 1000,
          completed: false,
        },
        {
          userId: user.id,
          episodeId: ep3.id,
          positionSec: 899,
          durationSec: 1000,
          completed: false,
        },
      ],
    })

    await service.setStatus(user.id, anime.id, 'WISH')
    await service.setStatus(user.id, anime.id, 'WISH')
    await service.setStatus(user.id, anime.id, 'DONE')

    const outbox = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id },
      orderBy: { seq: 'asc' },
    })
    expect(outbox.map((row) => [row.kind, row.status, row.episodeId])).toEqual([
      ['COLLECTION_STATUS', 'WISH', null],
      ['EPISODE_WATCHED', null, ep1.id],
      ['EPISODE_WATCHED', null, ep2.id],
      ['COLLECTION_STATUS', 'DONE', null],
    ])
  })

  it('re-follow reactivates cancelled episode events without duplicating rows', async () => {
    const { user, account } = await createLinkedUser()
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id })
    await prisma.watchProgress.create({
      data: {
        userId: user.id,
        episodeId: episode.id,
        positionSec: 1440,
        durationSec: 1440,
        completed: true,
      },
    })

    await service.setStatus(user.id, anime.id, 'WATCHING')
    await service.remove(user.id, anime.id)
    const [cancelled] = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id, kind: 'EPISODE_WATCHED' },
    })
    expect(cancelled.state).toBe('CANCELLED')
    await prisma.bangumiSyncOutbox.update({
      where: { seq: cancelled.seq },
      data: { attempts: 3, lastError: 'previous failure' },
    })

    await service.setStatus(user.id, anime.id, 'WATCHING')

    const rows = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id, kind: 'EPISODE_WATCHED' },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      seq: cancelled.seq,
      state: 'PENDING',
      attempts: 0,
      lastError: null,
    })
  })

  it('delete cancels only PENDING outbox rows for that anime', async () => {
    const { user, account } = await createLinkedUser()
    const anime = await createAnime(prisma)
    await prisma.libraryEntry.create({
      data: { userId: user.id, animeId: anime.id, status: 'WATCHING' },
    })
    await prisma.bangumiSyncOutbox.createMany({
      data: [
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'WISH',
          state: 'PENDING',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'WATCHING',
          state: 'PROCESSING',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'DONE',
          state: 'DONE',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'WATCHING',
          state: 'FAILED',
          lastError: 'failed',
        },
      ],
    })

    await expect(service.remove(user.id, anime.id)).resolves.toEqual({ deleted: true })

    const rows = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id },
      orderBy: { seq: 'asc' },
    })
    expect(rows.map((row) => row.state)).toEqual(['CANCELLED', 'PROCESSING', 'DONE', 'FAILED'])
    await expect(
      prisma.libraryEntry.findUnique({
        where: { userId_animeId: { userId: user.id, animeId: anime.id } },
      }),
    ).resolves.toBeNull()
  })

  it('rolls back progress, entry promotion, and outbox together on outbox failure', async () => {
    const { user } = await createLinkedUser()
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id })
    await prisma.libraryEntry.create({
      data: { userId: user.id, animeId: anime.id, status: 'WISH' },
    })
    await prisma.watchProgress.create({
      data: {
        userId: user.id,
        episodeId: episode.id,
        positionSec: 100,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
      },
    })

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION fail_bangumi_outbox_test()
        RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced outbox failure';
        END;
        $$ LANGUAGE plpgsql;
      `)
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_bangumi_outbox_test_trigger
        BEFORE INSERT ON "BangumiSyncOutbox"
        FOR EACH ROW EXECUTE FUNCTION fail_bangumi_outbox_test();
      `)

      await expect(
        service.updateProgress(user.id, episode.id, {
          positionSec: 1440,
          durationSec: 1440,
          completed: true,
          clientUpdatedAt: date('2026-01-02T00:00:00Z'),
        }),
      ).rejects.toThrow()
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS fail_bangumi_outbox_test_trigger ON "BangumiSyncOutbox"',
      )
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS fail_bangumi_outbox_test()')
    }

    await expect(
      prisma.libraryEntry.findUniqueOrThrow({
        where: { userId_animeId: { userId: user.id, animeId: anime.id } },
      }),
    ).resolves.toMatchObject({ status: 'WISH' })
    await expect(
      prisma.watchProgress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
      }),
    ).resolves.toMatchObject({ positionSec: 100, completed: false })
    expect(await prisma.bangumiSyncOutbox.count()).toBe(0)
  })
})
