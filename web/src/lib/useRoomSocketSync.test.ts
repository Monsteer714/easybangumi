import { act, renderHook, waitFor } from '@testing-library/react'
import type { RefObject } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiRoomMember, ApiRoomSnapshot, ApiRoomState, ApiRoomSummary } from '../api/types'
import type { VideoPlayerHandle } from '../components/player/VideoPlayer'
import { useRoomSocketSync } from './useRoomSocketSync'

const socketClient = vi.hoisted(() => ({
  io: vi.fn(),
}))

vi.mock('socket.io-client', () => ({ io: socketClient.io }))

interface FakeSocket {
  connected: boolean
  handlers: Map<string, (...args: unknown[]) => void>
  on: ReturnType<typeof vi.fn>
  emit: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

function createSocket(): FakeSocket {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const socket: FakeSocket = {
    connected: true,
    handlers,
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler)
      return socket
    }),
    emit: vi.fn(),
    disconnect: vi.fn(),
  }
  return socket
}

function makeSnapshot(
  options: {
    episodeId?: string
    version?: number
    playing?: boolean
    currentTime?: number
    hostId?: string
    guest?: boolean
  } = {},
): ApiRoomSnapshot {
  const episodeId = options.episodeId ?? 'e1'
  const version = options.version ?? 1
  const playing = options.playing ?? false
  const currentTime = options.currentTime ?? 0
  const hostId = options.hostId ?? 'u1'
  const host = { id: hostId, username: 'host', name: 'Host' }
  const members: ApiRoomMember[] = [
    {
      userId: hostId,
      role: 'HOST',
      joinedAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      user: host,
    },
  ]
  if (options.guest) {
    members.push({
      userId: 'u2',
      role: 'GUEST',
      joinedAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      user: { id: 'u2', username: 'guest', name: 'Guest' },
    })
  }
  const room: ApiRoomSummary = {
    id: 'r1',
    code: 'EBG-ABCD',
    name: 'Room',
    hostId,
    episodeId,
    status: 'OPEN',
    currentTime,
    playing,
    version,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    host,
    episode: {
      id: episodeId,
      number: Number(episodeId.replace(/\D/g, '')) || 1,
      title: null,
      titleJa: null,
      durationSec: 1440,
      anime: {
        id: 'a1',
        slug: 'anime',
        titleCn: 'Anime',
        titleJa: 'Anime',
        coverPath: null,
        year: 2026,
        totalEpisodes: 12,
      },
    },
    memberCount: members.length,
  }
  const state: ApiRoomState = {
    roomId: 'r1',
    episodeId,
    hostId,
    currentTime,
    playing,
    version,
    updatedAt: 1000,
    status: playing ? 'playing' : 'paused',
  }
  return { state, serverNow: 1000, members, room }
}

function makePlayerRef(): RefObject<VideoPlayerHandle | null> {
  return {
    current: {
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      getTime: vi.fn(() => 0),
      isPaused: vi.fn(() => true),
    },
  }
}

beforeEach(() => {
  socketClient.io.mockReset()
})

describe('useRoomSocketSync episode events', () => {
  it('emits room:episode with the current version and applies broadcasts', async () => {
    const socket = createSocket()
    socketClient.io.mockReturnValue(socket)
    const playerRef = makePlayerRef()
    const { result, unmount } = renderHook(() =>
      useRoomSocketSync({ roomId: 'r1', userId: 'u1', playerRef }),
    )

    await waitFor(() => expect(socket.handlers.has('room:snapshot')).toBe(true))
    act(() => socket.handlers.get('connect')?.())
    expect(socket.emit).toHaveBeenCalledWith('room:join', { roomId: 'r1' })

    const initial = makeSnapshot({ episodeId: 'e1', version: 1 })
    act(() => socket.handlers.get('room:snapshot')?.(initial))

    expect(result.current.room).toEqual(initial.room)
    expect(result.current.state).toEqual(initial.state)
    expect(result.current.role).toBe('host')
    expect(playerRef.current?.seek).toHaveBeenCalledTimes(1)

    let switched = false
    act(() => {
      switched = result.current.switchEpisode('e2')
    })
    expect(switched).toBe(true)
    expect(socket.emit).toHaveBeenCalledWith('room:episode', { episodeId: 'e2', version: 1 })

    act(() => result.current.notifyPlay())
    expect(socket.emit).toHaveBeenCalledWith('room:control', {
      action: 'play',
      time: 0,
      version: 1,
    })

    const next = makeSnapshot({ episodeId: 'e2', version: 2 })
    act(() =>
      socket.handlers.get('room:episode')?.({
        room: next.room,
        state: next.state,
        serverNow: 2000,
      }),
    )

    expect(result.current.room?.episodeId).toBe('e2')
    expect(result.current.state?.episodeId).toBe('e2')
    expect(result.current.state?.version).toBe(2)
    expect(playerRef.current?.seek).toHaveBeenCalledTimes(1)

    act(() => {
      switched = result.current.switchEpisode('e3')
    })
    expect(switched).toBe(true)
    expect(socket.emit).toHaveBeenLastCalledWith('room:episode', {
      episodeId: 'e3',
      version: 2,
    })

    const rejoined = makeSnapshot({ episodeId: 'e3', version: 3 })
    act(() => socket.handlers.get('room:snapshot')?.(rejoined))
    expect(result.current.room?.episodeId).toBe('e3')
    expect(playerRef.current?.seek).toHaveBeenCalledTimes(1)

    socket.connected = false
    act(() => {
      switched = result.current.switchEpisode('e4')
    })
    expect(switched).toBe(false)
    expect(socket.emit).not.toHaveBeenCalledWith('room:episode', {
      episodeId: 'e4',
      version: expect.anything(),
    })
    unmount()
  })

  it('marks the room offline when the socket client cannot load', async () => {
    socketClient.io.mockImplementationOnce(() => {
      throw new Error('socket client unavailable')
    })
    const playerRef = makePlayerRef()
    const { result, unmount } = renderHook(() =>
      useRoomSocketSync({ roomId: 'r1', userId: 'u1', playerRef }),
    )

    await waitFor(() => expect(result.current.role).toBe('offline'))
    expect(result.current.connected).toBe(false)
    expect(result.current.error).toBe('房间连接失败')
    let switched = true
    act(() => {
      switched = result.current.switchEpisode('e2')
    })
    expect(switched).toBe(false)
    unmount()
  })

  it('holds initial room playback until the player has started', async () => {
    const socket = createSocket()
    socketClient.io.mockReturnValue(socket)
    const playerRef = makePlayerRef()
    const startedRef = { current: false }
    const { result, unmount } = renderHook(() =>
      useRoomSocketSync({ roomId: 'r1', userId: 'u2', playerRef, startedRef }),
    )

    await waitFor(() => expect(socket.handlers.has('room:snapshot')).toBe(true))
    act(() => socket.handlers.get('connect')?.())
    const initial = makeSnapshot({ guest: true, playing: true, currentTime: 12, version: 2 })
    act(() => socket.handlers.get('room:snapshot')?.(initial))

    expect(result.current.room).toEqual(initial.room)
    expect(result.current.role).toBe('guest')
    expect(playerRef.current?.play).not.toHaveBeenCalled()
    expect(playerRef.current?.seek).not.toHaveBeenCalled()

    startedRef.current = true
    act(() => result.current.notifyPlay())
    expect(playerRef.current?.play).toHaveBeenCalled()
    expect(playerRef.current?.seek).toHaveBeenCalled()
    unmount()
  })

  it('rejects episode switching for guests', async () => {
    const socket = createSocket()
    socketClient.io.mockReturnValue(socket)
    const playerRef = makePlayerRef()
    const { result, unmount } = renderHook(() =>
      useRoomSocketSync({ roomId: 'r1', userId: 'u2', playerRef }),
    )

    await waitFor(() => expect(socket.handlers.has('room:snapshot')).toBe(true))
    const guestSnapshot = makeSnapshot({ guest: true, version: 4 })
    act(() => socket.handlers.get('room:snapshot')?.(guestSnapshot))

    expect(result.current.role).toBe('guest')
    let switched = true
    act(() => {
      switched = result.current.switchEpisode('e2')
    })
    expect(switched).toBe(false)
    expect(socket.emit).not.toHaveBeenCalledWith('room:episode', expect.anything())
    unmount()
  })
})
