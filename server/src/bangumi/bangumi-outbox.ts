import { BangumiOutboxKind, BangumiOutboxState, LibraryStatus, type Prisma } from '@prisma/client'

export type BangumiOutboxTx = Pick<
  Prisma.TransactionClient,
  'bangumiAccount' | 'bangumiSyncOutbox' | 'watchProgress'
>

export async function findLinkedBangumiAccountId(
  tx: BangumiOutboxTx,
  userId: string,
): Promise<string | null> {
  const account = await tx.bangumiAccount.findUnique({
    where: { userId },
    select: { id: true },
  })
  return account?.id ?? null
}

export async function enqueueCollectionStatusEvent(
  tx: BangumiOutboxTx,
  accountId: string,
  animeId: string,
  status: LibraryStatus,
  now = new Date(),
): Promise<void> {
  await tx.bangumiSyncOutbox.create({
    data: {
      accountId,
      kind: BangumiOutboxKind.COLLECTION_STATUS,
      animeId,
      status,
      nextAttemptAt: now,
    },
  })
}

export async function enqueueEpisodeWatchedEvent(
  tx: BangumiOutboxTx,
  accountId: string,
  animeId: string,
  episodeId: string,
  now = new Date(),
): Promise<void> {
  const existing = await tx.bangumiSyncOutbox.findUnique({
    where: {
      accountId_kind_episodeId: {
        accountId,
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId,
      },
    },
    select: { seq: true, state: true },
  })
  if (existing) {
    if (existing.state === BangumiOutboxState.CANCELLED) {
      await tx.bangumiSyncOutbox.updateMany({
        where: { seq: existing.seq, state: BangumiOutboxState.CANCELLED },
        data: {
          state: BangumiOutboxState.PENDING,
          attempts: 0,
          nextAttemptAt: now,
          lastError: null,
        },
      })
    }
    return
  }

  const created = await tx.bangumiSyncOutbox.createMany({
    data: [
      {
        accountId,
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        animeId,
        episodeId,
        nextAttemptAt: now,
      },
    ],
    skipDuplicates: true,
  })
  if (created.count === 0) {
    // A concurrent insert won the unique key; only reactivate if it was
    // already cancelled by the time it became visible.
    const current = await tx.bangumiSyncOutbox.findUnique({
      where: {
        accountId_kind_episodeId: {
          accountId,
          kind: BangumiOutboxKind.EPISODE_WATCHED,
          episodeId,
        },
      },
      select: { seq: true, state: true },
    })
    if (current?.state === BangumiOutboxState.CANCELLED) {
      await tx.bangumiSyncOutbox.updateMany({
        where: { seq: current.seq, state: BangumiOutboxState.CANCELLED },
        data: {
          state: BangumiOutboxState.PENDING,
          attempts: 0,
          nextAttemptAt: now,
          lastError: null,
        },
      })
    }
  }
}

export async function backfillCompletedEpisodeEvents(
  tx: BangumiOutboxTx,
  accountId: string,
  userId: string,
  animeId: string,
  now = new Date(),
): Promise<void> {
  const completed = await tx.watchProgress.findMany({
    where: {
      userId,
      completed: true,
      episode: { animeId },
    },
    select: { episodeId: true },
    orderBy: { episode: { number: 'asc' } },
  })
  for (const row of completed) {
    await enqueueEpisodeWatchedEvent(tx, accountId, animeId, row.episodeId, now)
  }
}

export async function cancelPendingOutboxForAnime(
  tx: BangumiOutboxTx,
  userId: string,
  animeId: string,
): Promise<void> {
  const accountId = await findLinkedBangumiAccountId(tx, userId)
  if (!accountId) return
  await tx.bangumiSyncOutbox.updateMany({
    where: { accountId, animeId, state: BangumiOutboxState.PENDING },
    data: { state: BangumiOutboxState.CANCELLED },
  })
}
