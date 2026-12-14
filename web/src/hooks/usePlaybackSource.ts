import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../api/client'
import { getPlaybackByAnimeEpisode } from '../api/playback'
import type { ApiPlaybackReady } from '../api/types'

export type PlaybackSourceState =
  | 'demo'
  | 'loading'
  | 'api'
  | 'processing'
  | 'failed'
  | 'unavailable'
  | 'auth'

export interface PlaybackSourceInput {
  slug: string
  episodeNumber: number
  available: boolean
  authStatus: 'loading' | 'authenticated' | 'anonymous' | 'unavailable'
  userId?: string
  demoMode: boolean
  refresh: () => void | Promise<void>
}

export interface PlaybackSourceResult {
  state: PlaybackSourceState
  playback: ApiPlaybackReady | null
  retry: () => void
}

interface ResolvedPlayback {
  key: string
  refresh: () => void | Promise<void>
  state: PlaybackSourceState
  playback: ApiPlaybackReady | null
}

export function usePlaybackSource(input: PlaybackSourceInput): PlaybackSourceResult {
  const { slug, episodeNumber, available, authStatus, userId, demoMode, refresh } = input
  const [attempt, setAttempt] = useState(0)
  const [resolved, setResolved] = useState<ResolvedPlayback | null>(null)

  const gateState: PlaybackSourceState | null = !available
    ? demoMode
      ? 'demo'
      : 'unavailable'
    : authStatus === 'loading'
      ? 'loading'
      : !userId
        ? demoMode
          ? 'demo'
          : 'auth'
        : null
  const requestKey =
    gateState === null
      ? `${slug}\u0000${episodeNumber}\u0000${userId ?? ''}\u0000${demoMode ? 'demo' : 'api'}\u0000${attempt}`
      : null

  useEffect(() => {
    if (requestKey === null) return
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    getPlaybackByAnimeEpisode(slug, episodeNumber, controller.signal)
      .then((result) => {
        if (!active) return
        if (result.ready && (result.hlsUrl || result.directUrl)) {
          setResolved({ key: requestKey, refresh, state: 'api', playback: result })
          return
        }
        setResolved({
          key: requestKey,
          refresh,
          state: result.ready ? 'unavailable' : result.reason,
          playback: null,
        })
      })
      .catch((error) => {
        if (!active) return
        setResolved({ key: requestKey, refresh, state: 'unavailable', playback: null })
        if (error instanceof ApiError && error.status === 401) void refresh()
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [requestKey, slug, episodeNumber, refresh])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  const match =
    requestKey !== null &&
    resolved !== null &&
    resolved.key === requestKey &&
    resolved.refresh === refresh
      ? resolved
      : null

  return {
    state: gateState ?? match?.state ?? 'loading',
    playback: gateState === null ? (match?.playback ?? null) : null,
    retry,
  }
}
