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

    await waitFor(() => expect(result.current.role).toBe('host'))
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
