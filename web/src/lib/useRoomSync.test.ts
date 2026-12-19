import { act, renderHook, waitFor } from '@testing-library/react'
import type { RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoPlayerHandle } from '../components/player/VideoPlayer'
import { useRoomSync, type RemoteEpisodeEvent } from './useRoomSync'

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = []
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  postMessage = vi.fn()
  close = vi.fn()
  name: string

  constructor(name: string) {
    this.name = name
    FakeBroadcastChannel.instances.push(this)
  }

  emit(data: unknown) {
    this.onmessage?.({ data } as MessageEvent<unknown>)
  }
}

function failLocalStorageWrites() {
  const original = window.localStorage
  const failing: Storage = {
    get length() {
      return original.length
    },
    clear: () => original.clear(),
    getItem: (key) => original.getItem(key),
    key: (index) => original.key(index),
    removeItem: (key) => original.removeItem(key),
    setItem: () => {
      throw new Error('quota exceeded')
    },
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: failing })
  return () => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: original })
  }
}

function makePlayerRef() {
  const player: VideoPlayerHandle = {
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    getTime: vi.fn(() => 0),
    isPaused: vi.fn(() => true),
  }
  return { current: player } satisfies RefObject<VideoPlayerHandle | null>
}

beforeEach(() => {
  FakeBroadcastChannel.instances = []
  window.localStorage.clear()
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useRoomSync episode messages', () => {
  it('broadcasts episode changes and applies remote episode events', async () => {
    const playerRef = makePlayerRef()
    const onRemoteEpisode = vi.fn<(event: RemoteEpisodeEvent) => void>()
    const { result, unmount } = renderHook(() =>
      useRoomSync('room-1', playerRef, [], onRemoteEpisode),
    )

    expect(result.current.role).toBe('host')
    const channel = FakeBroadcastChannel.instances[0]
    if (!channel) throw new Error('BroadcastChannel was not created')

    act(() => result.current.notifyEpisode(11, true))

    expect(channel.postMessage).toHaveBeenCalledWith({
      type: 'episode',
      sender: expect.any(String),
      episode: 11,
      time: 0,
      playing: true,
    })

    act(() =>
      channel.emit({
        type: 'episode',
        sender: 'other-tab',
        episode: 9,
        time: 0,
        playing: false,
      }),
    )

    expect(onRemoteEpisode).toHaveBeenCalledWith({ episode: 9, time: 0, playing: false })
    expect(result.current.isApplying()).toBe(true)
    unmount()
  })
})

describe('useRoomSync host lock', () => {
  it('starts as guest when another tab holds a fresh host lock', () => {
    window.localStorage.setItem(
      'fanyu.room.host.room-1',
      JSON.stringify({ id: 'other-tab', ts: Date.now() }),
    )
    const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))

    expect(result.current.role).toBe('guest')
    unmount()
  })

  it('claims a stale lock and releases it on pagehide', () => {
    window.localStorage.setItem(
      'fanyu.room.host.room-1',
      JSON.stringify({ id: 'old-tab', ts: Date.now() - 20_000 }),
    )
    const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))

    expect(result.current.role).toBe('host')
    const claimed = JSON.parse(window.localStorage.getItem('fanyu.room.host.room-1') ?? '{}') as {
      id?: string
    }
    expect(claimed.id).toBeTruthy()
    expect(claimed.id).not.toBe('old-tab')

    window.dispatchEvent(new Event('pagehide'))
    expect(window.localStorage.getItem('fanyu.room.host.room-1')).toBeNull()
    unmount()
  })

  it('demotes the old host when another tab takes over the lock', () => {
    vi.useFakeTimers()
    try {
      const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))
      expect(result.current.role).toBe('host')

      window.localStorage.setItem(
        'fanyu.room.host.room-1',
        JSON.stringify({ id: 'new-host', ts: Date.now() }),
      )
      act(() => {
        vi.advanceTimersByTime(2200)
      })

      expect(result.current.role).toBe('guest')
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('demotes the host when the lock cannot be refreshed', () => {
    vi.useFakeTimers()
    try {
      const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))
      expect(result.current.role).toBe('host')

      const restoreStorage = failLocalStorageWrites()
      act(() => {
        vi.advanceTimersByTime(2200)
      })

      expect(result.current.role).toBe('guest')
      restoreStorage()
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to guest when the host lock cannot be written', async () => {
    const restoreStorage = failLocalStorageWrites()
    const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))

    await waitFor(() => expect(result.current.role).toBe('guest'))
    restoreStorage()
    unmount()
  })

  it('falls back to solo when BroadcastChannel is unavailable', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new Error('unsupported')
        }
      },
    )
    const { result, unmount } = renderHook(() => useRoomSync('room-1', makePlayerRef(), []))

    await waitFor(() => expect(result.current.role).toBe('solo'))
    unmount()
  })
})
