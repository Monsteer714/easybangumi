import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { ApiError } from '../api/client'
import type { ApiPlaybackReady, ApiPlaybackResponse } from '../api/types'
import { usePlaybackSource, type PlaybackSourceInput } from './usePlaybackSource'

const api = vi.hoisted(() => ({
  getPlaybackByAnimeEpisode: vi.fn(),
}))

vi.mock('../api/playback', () => api)

function readyPlayback(overrides: Partial<ApiPlaybackReady> = {}): ApiPlaybackReady {
  const base: ApiPlaybackReady = {
    ready: true,
    episode: {
      id: 'episode-1',
      number: 1,
      title: '第 1 话',
      titleJa: '第1話',
      airDate: '2026-01-01T00:00:00.000Z',
      durationSec: 1440,
    },
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: null,
      year: 2023,
      season: 'FALL',
      status: 'AIRING',
      totalEpisodes: 12,
      airedEpisodes: 12,
    },
    mediaSource: {
      id: 'media-source-1',
      state: 'READY',
      width: 1920,
      height: 1080,
      bitrateKbps: 8000,
      posterUrl: null,
    },
    hlsUrl: '/media/hls/master.m3u8',
    directUrl: null,
    subtitles: [],
    trickplayUrl: null,
    durationSec: 1440,
    width: 1920,
    height: 1080,
    progress: null,
  }
  return { ...base, ...overrides }
}

function makeInput(overrides: Partial<PlaybackSourceInput> = {}): PlaybackSourceInput {
  return {
    slug: 'frieren',
    episodeNumber: 1,
    available: true,
    authStatus: 'authenticated',
    userId: 'user-1',
    demoMode: false,
    refresh: vi.fn(),
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function renderSource(input: PlaybackSourceInput) {
  return renderHook(({ current }: { current: PlaybackSourceInput }) => usePlaybackSource(current), {
    initialProps: { current: input },
  })
}

beforeEach(() => {
  api.getPlaybackByAnimeEpisode.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('usePlaybackSource', () => {
  it('keeps an unaired episode off the API', () => {
    const unavailable = renderSource(makeInput({ available: false }))
    expect(unavailable.result.current.state).toBe('unavailable')
    expect(unavailable.result.current.playback).toBeNull()
    unavailable.unmount()

    const demo = renderSource(makeInput({ available: false, demoMode: true }))
    expect(demo.result.current.state).toBe('demo')
    expect(demo.result.current.playback).toBeNull()
    expect(api.getPlaybackByAnimeEpisode).not.toHaveBeenCalled()
  })

  it('stays loading while auth is loading', () => {
    const { result } = renderSource(
      makeInput({ authStatus: 'loading', userId: undefined, demoMode: true }),
    )
    expect(result.current.state).toBe('loading')
    expect(result.current.playback).toBeNull()
    expect(api.getPlaybackByAnimeEpisode).not.toHaveBeenCalled()
  })

  it('gates anonymous users to auth or demo', () => {
    const auth = renderSource(makeInput({ authStatus: 'anonymous', userId: undefined }))
    expect(auth.result.current.state).toBe('auth')
    expect(auth.result.current.playback).toBeNull()
    auth.unmount()

    const demo = renderSource(
      makeInput({ authStatus: 'anonymous', userId: undefined, demoMode: true }),
    )
    expect(demo.result.current.state).toBe('demo')
    expect(demo.result.current.playback).toBeNull()
    expect(api.getPlaybackByAnimeEpisode).not.toHaveBeenCalled()
  })

  it('exposes ready HLS playback', async () => {
    const payload = readyPlayback()
    api.getPlaybackByAnimeEpisode.mockResolvedValue(payload)
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('api'))
    expect(result.current.playback).toEqual(payload)
    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(1)
    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledWith(
      'frieren',
      1,
      expect.any(AbortSignal),
    )
  })

  it('exposes ready direct-only playback', async () => {
    const payload = readyPlayback({ hlsUrl: null, directUrl: '/media/direct.mp4' })
    api.getPlaybackByAnimeEpisode.mockResolvedValue(payload)
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('api'))
    expect(result.current.playback).toEqual(payload)
  })

  it('marks ready playback without a URL as unavailable', async () => {
    api.getPlaybackByAnimeEpisode.mockResolvedValue(
      readyPlayback({ hlsUrl: null, directUrl: null }),
    )
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('unavailable'))
    expect(result.current.playback).toBeNull()
  })

  it('maps a processing response to processing', async () => {
    const response: ApiPlaybackResponse = { ready: false, reason: 'processing' }
    api.getPlaybackByAnimeEpisode.mockResolvedValue(response)
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('processing'))
    expect(result.current.playback).toBeNull()
  })

  it('maps a failed response to failed', async () => {
    const response: ApiPlaybackResponse = {
      ready: false,
      reason: 'failed',
      error: 'transcode failed',
    }
    api.getPlaybackByAnimeEpisode.mockResolvedValue(response)
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('failed'))
    expect(result.current.playback).toBeNull()
  })

  it('refreshes auth once on a 401 response', async () => {
    const refresh = vi.fn()
    api.getPlaybackByAnimeEpisode.mockRejectedValue(new ApiError(401, 'Unauthorized', null))
    const { result } = renderSource(makeInput({ refresh }))

    await waitFor(() => {
      expect(result.current.state).toBe('unavailable')
      expect(refresh).toHaveBeenCalledTimes(1)
    })
    expect(result.current.playback).toBeNull()

    await act(async () => {
      await Promise.resolve()
    })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('re-requests the episode on retry', async () => {
    const payload = readyPlayback()
    const processing: ApiPlaybackResponse = { ready: false, reason: 'processing' }
    api.getPlaybackByAnimeEpisode.mockResolvedValueOnce(processing).mockResolvedValueOnce(payload)
    const { result } = renderSource(makeInput())

    await waitFor(() => expect(result.current.state).toBe('processing'))
    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(1)

    act(() => {
      result.current.retry()
    })

    await waitFor(() => expect(result.current.state).toBe('api'))
    expect(result.current.playback).toEqual(payload)
    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(2)
  })

  it('ignores a stale response after switching episodes', async () => {
    const first = deferred<ApiPlaybackResponse>()
    const second = deferred<ApiPlaybackResponse>()
    const firstPayload = readyPlayback({ hlsUrl: '/media/ep-1.m3u8' })
    const secondPayload = readyPlayback({
      episode: { ...readyPlayback().episode, id: 'episode-2', number: 2 },
      hlsUrl: '/media/ep-2.m3u8',
    })
    api.getPlaybackByAnimeEpisode
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const input = makeInput()
    const { result, rerender } = renderSource(input)

    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(1)
    const firstSignal = api.getPlaybackByAnimeEpisode.mock.calls[0]?.[2] as AbortSignal

    rerender({ current: { ...input, episodeNumber: 2 } })
    expect(api.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(2)
    expect(firstSignal.aborted).toBe(true)

    await act(async () => {
      second.resolve(secondPayload)
      await second.promise
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state).toBe('api'))
    expect(result.current.playback).toEqual(secondPayload)

    await act(async () => {
      first.resolve(firstPayload)
      await first.promise
      await Promise.resolve()
    })
    expect(result.current.state).toBe('api')
    expect(result.current.playback).toEqual(secondPayload)
  })

  it('aborts the request on unmount and ignores the late response', async () => {
    const request = deferred<ApiPlaybackResponse>()
    api.getPlaybackByAnimeEpisode.mockReturnValue(request.promise)
    const { result, unmount } = renderSource(makeInput())

    const signal = api.getPlaybackByAnimeEpisode.mock.calls[0]?.[2] as AbortSignal
    expect(signal.aborted).toBe(false)

    unmount()
    expect(signal.aborted).toBe(true)

    await act(async () => {
      request.resolve(readyPlayback())
      await request.promise
      await Promise.resolve()
    })
    expect(result.current.state).toBe('loading')
    expect(result.current.playback).toBeNull()
  })
})
