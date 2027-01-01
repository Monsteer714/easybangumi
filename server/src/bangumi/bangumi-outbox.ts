import { BangumiOutboxKind, BangumiOutboxState, LibraryStatus, type Prisma } from '@prisma/client'
import type { JobsPort } from '../jobs/contracts'
import { isEpisodeCompleted } from '../library/progress'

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
): Promise<number> {
  const created = await tx.bangumiSyncOutbox.create({
    data: {
      accountId,
      kind: BangumiOutboxKind.COLLECTION_STATUS,
      animeId,
      status,
      nextAttemptAt: now,
    },
    select: { seq: true },
  })
  return created.seq
}

export async function enqueueEpisodeWatchedEvent(
  tx: BangumiOutboxTx,
  accountId: string,
  animeId: string,
  episodeId: string,
  now = new Date(),
): Promise<number | null> {
  const uniqueKey = {
    accountId_kind_episodeId: {
      accountId,
      kind: BangumiOutboxKind.EPISODE_WATCHED,
      episodeId,
    },
  }
  const existing = await tx.bangumiSyncOutbox.findUnique({
    where: uniqueKey,
    select: { seq: true, state: true },
  })
  if (existing) {
    if (existing.state === BangumiOutboxState.CANCELLED) {
      const reactivated = await tx.bangumiSyncOutbox.updateMany({
        where: { seq: existing.seq, state: BangumiOutboxState.CANCELLED },
        data: {
          state: BangumiOutboxState.PENDING,
          attempts: 0,
          nextAttemptAt: now,
          lastError: null,
        },
      })
      return reactivated.count > 0 ? existing.seq : null
    }
    return null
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
  if (created.count > 0) {
    const row = await tx.bangumiSyncOutbox.findUnique({
      where: uniqueKey,
      select: { seq: true },
    })
    return row?.seq ?? null
  }

  // A concurrent insert won the unique key; only reactivate if it was
  // already cancelled by the time it became visible.
  const current = await tx.bangumiSyncOutbox.findUnique({
    where: uniqueKey,
    select: { seq: true, state: true },
  })
  if (current?.state !== BangumiOutboxState.CANCELLED) return null
  const reactivated = await tx.bangumiSyncOutbox.updateMany({
    where: { seq: current.seq, state: BangumiOutboxState.CANCELLED },
    data: {
      state: BangumiOutboxState.PENDING,
      attempts: 0,
      nextAttemptAt: now,
      lastError: null,
    },
  })
  return reactivated.count > 0 ? current.seq : null
}

export async function backfillCompletedEpisodeEvents(
  tx: BangumiOutboxTx,
  accountId: string,
  userId: string,
  animeId: string,
  now = new Date(),
): Promise<number[]> {
  const rows = await tx.watchProgress.findMany({
    where: { userId, episode: { animeId } },
    select: {
      episodeId: true,
      positionSec: true,
      durationSec: true,
      completed: true,
    },
    orderBy: { episode: { number: 'asc' } },
  })
  const seqs: number[] = []
  for (const row of rows) {
    if (!isEpisodeCompleted(row)) continue
    const seq = await enqueueEpisodeWatchedEvent(tx, accountId, animeId, row.episodeId, now)
    if (seq !== null) seqs.push(seq)
  }
  return seqs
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

export function bestEffortEnqueueBangumiSync(
  jobs: JobsPort | undefined,
  seqs: number[],
  onError: (seq: number) => void,
): void {
  if (!jobs) return
  for (const seq of [...new Set(seqs)].sort((left, right) => left - right)) {
    try {
      void Promise.resolve(jobs.enqueueBangumiSync(seq)).catch(() => onError(seq))
    } catch {
      onError(seq)
    }
  }
}
