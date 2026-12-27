import { BangumiOutboxKind, BangumiOutboxState, LibraryStatus } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  backfillCompletedEpisodeEvents,
  type BangumiOutboxTx,
  cancelPendingOutboxForAnime,
  enqueueCollectionStatusEvent,
  enqueueEpisodeWatchedEvent,
  findLinkedBangumiAccountId,
} from './bangumi-outbox'

function createTx() {
  return {
    bangumiAccount: { findUnique: vi.fn() },
    bangumiSyncOutbox: {
      create: vi.fn(),
      createMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    watchProgress: { findMany: vi.fn() },
  }
}

describe('Bangumi outbox write helpers', () => {
  let tx: ReturnType<typeof createTx>
  let outboxTx: BangumiOutboxTx

  beforeEach(() => {
    tx = createTx()
    outboxTx = tx as unknown as BangumiOutboxTx
    tx.bangumiSyncOutbox.create.mockResolvedValue({})
    tx.bangumiSyncOutbox.createMany.mockResolvedValue({ count: 1 })
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue(null)
    tx.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 0 })
  })

  it('finds the linked account regardless of its status', async () => {
    tx.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1' })
    await expect(findLinkedBangumiAccountId(outboxTx, 'u1')).resolves.toBe('acct-1')
    expect(tx.bangumiAccount.findUnique).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      select: { id: true },
    })

    tx.bangumiAccount.findUnique.mockResolvedValue(null)
    await expect(findLinkedBangumiAccountId(outboxTx, 'u2')).resolves.toBeNull()
  })

  it('appends collection status events with the supplied timestamp', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    await enqueueCollectionStatusEvent(outboxTx, 'acct-1', 'a1', LibraryStatus.DONE, now)

    expect(tx.bangumiSyncOutbox.create).toHaveBeenCalledWith({
      data: {
        accountId: 'acct-1',
        kind: BangumiOutboxKind.COLLECTION_STATUS,
        animeId: 'a1',
        status: LibraryStatus.DONE,
        nextAttemptAt: now,
      },
    })
  })

  it('creates a missing episode event once and skips existing non-cancelled rows', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    await enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1', now)
    expect(tx.bangumiSyncOutbox.createMany).toHaveBeenCalledWith({
      data: [
        {
          accountId: 'acct-1',
          kind: BangumiOutboxKind.EPISODE_WATCHED,
          animeId: 'a1',
          episodeId: 'ep1',
          nextAttemptAt: now,
        },
      ],
      skipDuplicates: true,
    })

    tx.bangumiSyncOutbox.createMany.mockClear()
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 4,
      state: BangumiOutboxState.DONE,
    })
    await enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep2', now)
    expect(tx.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    expect(tx.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
  })

  it('reactivates cancelled episode events with a fresh retry budget', async () => {
    const now = new Date('2026-01-02T00:00:00.000Z')
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 7,
      state: BangumiOutboxState.CANCELLED,
    })

    await enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1', now)

    expect(tx.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith({
      where: { seq: 7, state: BangumiOutboxState.CANCELLED },
      data: {
        state: BangumiOutboxState.PENDING,
        attempts: 0,
        nextAttemptAt: now,
        lastError: null,
      },
    })
    expect(tx.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
  })

  it('handles a concurrent create that is already cancelled', async () => {
    tx.bangumiSyncOutbox.createMany.mockResolvedValue({ count: 0 })
    tx.bangumiSyncOutbox.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ seq: 9, state: BangumiOutboxState.CANCELLED })

    await enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1')

    expect(tx.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { seq: 9, state: BangumiOutboxState.CANCELLED },
      }),
    )
  })

  it('backfills completed episodes in episode-number order', async () => {
    tx.watchProgress.findMany.mockResolvedValue([{ episodeId: 'ep1' }, { episodeId: 'ep2' }])

    await backfillCompletedEpisodeEvents(outboxTx, 'acct-1', 'u1', 'a1')

    expect(tx.watchProgress.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', completed: true, episode: { animeId: 'a1' } },
      select: { episodeId: true },
      orderBy: { episode: { number: 'asc' } },
    })
    expect(tx.bangumiSyncOutbox.createMany).toHaveBeenCalledTimes(2)
  })

  it('cancels only pending rows for the linked account', async () => {
    tx.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1' })
    await cancelPendingOutboxForAnime(outboxTx, 'u1', 'a1')
    expect(tx.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith({
      where: {
        accountId: 'acct-1',
        animeId: 'a1',
        state: BangumiOutboxState.PENDING,
      },
      data: { state: BangumiOutboxState.CANCELLED },
    })

    tx.bangumiSyncOutbox.updateMany.mockClear()
    tx.bangumiAccount.findUnique.mockResolvedValue(null)
    await cancelPendingOutboxForAnime(outboxTx, 'u2', 'a1')
    expect(tx.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
  })
})
