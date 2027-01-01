import { MediaState } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import { MAX_MEDIA_ERROR_LENGTH, MediaService } from './media.service'

interface MediaWrite {
  state?: MediaState
  readyAt?: Date | null
  error?: string | null
  hlsPath?: string | null
  directPath?: string | null
  width?: number | null
  height?: number | null
  bitrateKbps?: number | null
  sizeBytes?: bigint | null
}

interface UpsertCall {
  where: { episodeId: string }
  create: MediaWrite & { episodeId?: string }
  update: MediaWrite
}

function buildService() {
  const findUnique = vi
    .fn<(args: { where: { episodeId: string } }) => Promise<unknown>>()
    .mockResolvedValue(null)
  const upsert = vi.fn<(args: UpsertCall) => Promise<unknown>>().mockResolvedValue(undefined)
  const update =
    vi.fn<(args: { where: { episodeId: string }; data: MediaWrite }) => Promise<unknown>>()
  const prisma = { mediaSource: { findUnique, upsert, update } }
  const service = new MediaService(prisma as unknown as PrismaService)
  return { service, findUnique, upsert, update }
}

describe('MediaService', () => {
  it('returns a stored source', async () => {
    const { service, findUnique } = buildService()
    const source = { id: 'source-1', episodeId: 'ep-1', state: MediaState.READY }
    findUnique.mockResolvedValue(source)

    await expect(service.getSource('ep-1')).resolves.toBe(source)
    expect(findUnique).toHaveBeenCalledWith({ where: { episodeId: 'ep-1' } })
  })

  it('returns null when no source exists', async () => {
    const { service } = buildService()
    await expect(service.getSource('ep-1')).resolves.toBeNull()
  })

  it('marks a source as PROCESSING without discarding published paths', async () => {
    const { service, upsert } = buildService()

    await service.markProcessing('ep-1')

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { episodeId: 'ep-1' },
        create: { episodeId: 'ep-1', state: MediaState.PROCESSING },
        update: expect.objectContaining({
          state: MediaState.PROCESSING,
          error: null,
        }),
      }),
    )
    const update = upsert.mock.calls[0]?.[0].update
    expect(update).not.toHaveProperty('hlsPath')
    expect(update).not.toHaveProperty('directPath')
  })

  it('marks a source as READY with its media metadata and first readyAt', async () => {
    const { service, upsert } = buildService()

    await service.markReady('ep-1', {
      hlsPath: 'hls/anime-1/ep-1/master.m3u8',
      directPath: null,
      width: 1920,
      height: 1080,
      bitrateKbps: 8_000,
      sizeBytes: 1_234n,
    })

    const call = upsert.mock.calls[0]?.[0]
    expect(call?.update).toEqual(
      expect.objectContaining({
        state: MediaState.READY,
        hlsPath: 'hls/anime-1/ep-1/master.m3u8',
        directPath: null,
        sizeBytes: 1_234n,
        error: null,
      }),
    )
    expect(call?.update.readyAt).toBeInstanceOf(Date)
    expect(call?.create.readyAt).toBeInstanceOf(Date)
  })

  it('preserves the first readyAt when media is republished', async () => {
    const { service, findUnique, upsert } = buildService()
    const firstReadyAt = new Date('2026-12-01T00:00:00.000Z')
    findUnique.mockResolvedValue({ readyAt: firstReadyAt })

    await service.markReady('ep-1', { hlsPath: 'hls/anime-1/ep-1/master.m3u8', directPath: null })

    const call = upsert.mock.calls[0]?.[0]
    expect(call?.update.readyAt).toBe(firstReadyAt)
    expect(call?.create.readyAt).toBe(firstReadyAt)
  })

  it('leaves readyAt unset until a playable path is published', async () => {
    const { service, upsert } = buildService()

    await service.markReady('ep-1', { hlsPath: null, directPath: null })

    const call = upsert.mock.calls[0]?.[0]
    expect(call?.update.readyAt).toBeNull()
    expect(call?.create.readyAt).toBeNull()
  })

  it('keeps an existing readyAt even if a later publication has no path', async () => {
    const { service, findUnique, upsert } = buildService()
    const firstReadyAt = new Date('2026-12-01T00:00:00.000Z')
    findUnique.mockResolvedValue({ readyAt: firstReadyAt })

    await service.markReady('ep-1', { hlsPath: null, directPath: null })

    expect(upsert.mock.calls[0]?.[0].update.readyAt).toBe(firstReadyAt)
  })

  it('marks a source as FAILED and truncates the error', async () => {
    const { service, upsert } = buildService()
    const longMessage = 'x'.repeat(MAX_MEDIA_ERROR_LENGTH + 500)

    await service.markFailed('ep-1', new Error(longMessage))

    const call = upsert.mock.calls[0]?.[0]
    expect(call?.update.state).toBe(MediaState.FAILED)
    expect(call?.update.hlsPath).toBeNull()
    expect(call?.update.error).toHaveLength(MAX_MEDIA_ERROR_LENGTH)
  })

  it('keeps previously published media playable when a retry fails', async () => {
    const { service, findUnique, upsert, update } = buildService()
    findUnique.mockResolvedValue({
      id: 'source-1',
      episodeId: 'ep-1',
      state: MediaState.READY,
      readyAt: new Date('2026-12-01T00:00:00.000Z'),
      hlsPath: 'hls/anime-1/ep-1/master.m3u8',
      directPath: null,
      width: 1920,
      height: 1080,
    })

    await service.markFailed('ep-1', new Error('retry failed'))

    expect(update).toHaveBeenCalledWith({
      where: { episodeId: 'ep-1' },
      data: { state: MediaState.READY, error: 'retry failed' },
    })
    expect(upsert).not.toHaveBeenCalled()
  })

  it('records readyAt when a failed retry restores playable media without one', async () => {
    const { service, findUnique, update } = buildService()
    findUnique.mockResolvedValue({
      id: 'source-1',
      episodeId: 'ep-1',
      state: MediaState.FAILED,
      readyAt: null,
      hlsPath: 'hls/anime-1/ep-1/master.m3u8',
      directPath: null,
    })

    await service.markFailed('ep-1', new Error('retry failed'))

    const data = update.mock.calls[0]?.[0].data
    expect(data).toEqual(
      expect.objectContaining({ state: MediaState.READY, error: 'retry failed' }),
    )
    expect(data?.readyAt).toBeInstanceOf(Date)
  })

  it('builds encoded media URLs', () => {
    const { service } = buildService()

    expect(service.mediaUrl('hls/anime-1/ep-1/master.m3u8')).toBe(
      '/media/hls/anime-1/ep-1/master.m3u8',
    )
    expect(service.mediaUrl('subtitles/中文 字幕.vtt')).toBe(
      '/media/subtitles/%E4%B8%AD%E6%96%87%20%E5%AD%97%E5%B9%95.vtt',
    )
  })

  it('rejects unsafe relative media paths', () => {
    const { service } = buildService()

    expect(() => service.mediaUrl('../secret')).toThrow('Unsafe media path')
    expect(() => service.mediaUrl('hls/../../secret')).toThrow('Unsafe media path')
    expect(() => service.mediaUrl('/etc/passwd')).toThrow('Unsafe media path')
    expect(() => service.mediaUrl('hls\\..\\secret')).toThrow('Unsafe media path')
    expect(() => service.mediaUrl('hls//master.m3u8')).toThrow('Unsafe media path')
    expect(() => service.mediaUrl('')).toThrow('Unsafe media path')
  })
})
