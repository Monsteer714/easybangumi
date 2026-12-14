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

export function usePlaybackSource(input: PlaybackSourceInput): PlaybackSourceResult {
  const { slug, episodeNumber, available, authStatus, userId, demoMode, refresh } = input
  const [state, setState] = useState<PlaybackSourceState>(demoMode ? 'demo' : 'loading')
  const [playback, setPlayback] = useState<ApiPlaybackReady | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setPlayback(null)
    if (!available) {
      setState(demoMode ? 'demo' : 'unavailable')
      return
    }
    if (authStatus === 'loading') {
      setState('loading')
      return
    }
    if (!userId) {
      setState(demoMode ? 'demo' : 'auth')
      return
    }
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    setState('loading')
    getPlaybackByAnimeEpisode(slug, episodeNumber, controller.signal)
      .then((result) => {
        if (!active) return
        if (result.ready && (result.hlsUrl || result.directUrl)) {
          setPlayback(result)
          setState('api')
          return
        }
        setPlayback(null)
        setState(result.ready ? 'unavailable' : result.reason)
      })
      .catch((error) => {
        if (!active) return
        setPlayback(null)
        setState('unavailable')
        if (error instanceof ApiError && error.status === 401) void refresh()
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [slug, episodeNumber, available, authStatus, userId, demoMode, refresh, attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  return { state, playback, retry }
}
