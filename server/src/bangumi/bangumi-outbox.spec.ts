import { BangumiOutboxKind, BangumiOutboxState, LibraryStatus } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobsPort } from '../jobs/contracts'
import {
  backfillCompletedEpisodeEvents,
  type BangumiOutboxTx,
  bestEffortEnqueueBangumiSync,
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
    tx.bangumiSyncOutbox.create.mockResolvedValue({ seq: 11 })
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

  it('appends collection status events with the supplied timestamp and returns the seq', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    await expect(
      enqueueCollectionStatusEvent(outboxTx, 'acct-1', 'a1', LibraryStatus.DONE, now),
    ).resolves.toBe(11)

    expect(tx.bangumiSyncOutbox.create).toHaveBeenCalledWith({
      data: {
        accountId: 'acct-1',
        kind: BangumiOutboxKind.COLLECTION_STATUS,
        animeId: 'a1',
        status: LibraryStatus.DONE,
        nextAttemptAt: now,
      },
      select: { seq: true },
    })
  })

  it('creates a missing episode event once and skips existing non-cancelled rows', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    tx.bangumiSyncOutbox.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ seq: 12 })
    await expect(enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1', now)).resolves.toBe(12)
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
    tx.bangumiSyncOutbox.findUnique.mockReset()
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 4,
      state: BangumiOutboxState.DONE,
    })
    await expect(
      enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep2', now),
    ).resolves.toBeNull()
    expect(tx.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    expect(tx.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
  })

  it('reactivates cancelled episode events with a fresh retry budget', async () => {
    const now = new Date('2026-01-02T00:00:00.000Z')
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 7,
      state: BangumiOutboxState.CANCELLED,
    })
    tx.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 1 })

    await expect(enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1', now)).resolves.toBe(7)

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
    tx.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 1 })

    await expect(enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1')).resolves.toBe(9)

    expect(tx.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { seq: 9, state: BangumiOutboxState.CANCELLED },
      }),
    )
  })

  it('returns null for a concurrent non-cancelled create and a lost reactivation race', async () => {
    tx.bangumiSyncOutbox.createMany.mockResolvedValue({ count: 0 })
    tx.bangumiSyncOutbox.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ seq: 9, state: BangumiOutboxState.PENDING })

    await expect(enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1')).resolves.toBeNull()

    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 10,
      state: BangumiOutboxState.CANCELLED,
    })
    await expect(enqueueEpisodeWatchedEvent(outboxTx, 'acct-1', 'a1', 'ep1')).resolves.toBeNull()
    expect(tx.bangumiSyncOutbox.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { seq: 10, state: BangumiOutboxState.CANCELLED } }),
    )
  })

  it('backfills stored or ratio-derived completed episodes in episode-number order', async () => {
    tx.watchProgress.findMany.mockResolvedValue([
      { episodeId: 'ep1', positionSec: 10, durationSec: 1000, completed: true },
      { episodeId: 'ep2', positionSec: 900, durationSec: 1000, completed: false },
      { episodeId: 'ep3', positionSec: 899, durationSec: 1000, completed: false },
    ])
    tx.bangumiSyncOutbox.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ seq: 21 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ seq: 22 })

    await expect(backfillCompletedEpisodeEvents(outboxTx, 'acct-1', 'u1', 'a1')).resolves.toEqual([
      21, 22,
    ])

    expect(tx.watchProgress.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', episode: { animeId: 'a1' } },
      select: {
        episodeId: true,
        positionSec: true,
        durationSec: true,
        completed: true,
      },
      orderBy: { episode: { number: 'asc' } },
    })
    expect(tx.bangumiSyncOutbox.createMany).toHaveBeenCalledTimes(2)
  })

  it('skips null seqs when a backfilled episode is already pending', async () => {
    tx.watchProgress.findMany.mockResolvedValue([
      { episodeId: 'ep1', positionSec: 1440, durationSec: 1440, completed: true },
    ])
    tx.bangumiSyncOutbox.findUnique.mockResolvedValue({
      seq: 3,
      state: BangumiOutboxState.PENDING,
    })

    await expect(backfillCompletedEpisodeEvents(outboxTx, 'acct-1', 'u1', 'a1')).resolves.toEqual(
      [],
    )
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

describe('bestEffortEnqueueBangumiSync', () => {
  it('does nothing without a jobs port', () => {
    expect(() => bestEffortEnqueueBangumiSync(undefined, [1], vi.fn())).not.toThrow()
  })

  it('enqueues unique seqs in ascending order without throwing', async () => {
    const enqueue = vi.fn(async (_seq: number) => undefined)
    const onError = vi.fn()

    bestEffortEnqueueBangumiSync(
      { enqueueBangumiSync: enqueue } as unknown as JobsPort,
      [5, 2, 5, 1],
      onError,
    )

    await Promise.resolve()
    expect(enqueue.mock.calls).toEqual([[1], [2], [5]])
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports synchronous throws and rejected promises without propagating', async () => {
    const enqueue = vi
      .fn<(outboxId: number) => Promise<void>>()
      .mockRejectedValueOnce(new Error('async redis down'))
      .mockImplementationOnce(() => {
        throw new Error('sync redis down')
      })
      .mockResolvedValueOnce(undefined)
    const onError = vi.fn()

    expect(() =>
      bestEffortEnqueueBangumiSync(
        { enqueueBangumiSync: enqueue } as unknown as JobsPort,
        [3, 6, 8],
        onError,
      ),
    ).not.toThrow()
    await Promise.resolve()

    expect(enqueue).toHaveBeenCalledTimes(3)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(new Set(onError.mock.calls.flat())).toEqual(new Set([3, 6]))
  })
})
