import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ForwardedRef } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type {
  ApiAnimeDetail,
  ApiPlaybackReady,
  ApiRoomSnapshot,
  ApiRoomState,
  ApiRoomSummary,
  ApiUser,
} from '../api/types'
import type { RoomSocketSync } from '../lib/useRoomSocketSync'
import { makeApiAnime, makeApiDetail, makeApiEpisode, makePlaybackReady } from '../test/factories'
import { RoomPage } from './RoomPage'

const api = vi.hoisted(() => ({
  joinRoom: vi.fn(),
  fetchAnimeDetail: vi.fn(),
  getPlaybackByEpisode: vi.fn(),
  saveProgress: vi.fn(),
  toast: vi.fn(),
}))

const auth = vi.hoisted(() => ({
  user: { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' } as ApiUser | null,
  status: 'authenticated' as 'loading' | 'authenticated' | 'anonymous',
  refresh: vi.fn(),
}))

const library = vi.hoisted(() => ({
  saveProgress: vi.fn(),
}))

const socketSync = vi.hoisted(() => ({
  value: null as unknown as RoomSocketSync,
  force: null as (() => void) | null,
}))

const playerControl = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
}))

vi.mock('../lib/runtime', () => ({ DEMO_MODE: false }))

vi.mock('../api/rooms', () => ({ joinRoom: api.joinRoom }))

vi.mock('../api/catalog', () => ({ getAnime: api.fetchAnimeDetail }))

vi.mock('../api/playback', () => ({ getPlaybackByEpisode: api.getPlaybackByEpisode }))

vi.mock('../api/library', () => ({ saveProgress: api.saveProgress }))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: auth.user, status: auth.status, refresh: auth.refresh }),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({ items: [] }),
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({ saveProgress: library.saveProgress }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: api.toast }),
}))

vi.mock('../lib/useRoomSocketSync', async () => {
  const React = await import('react')
  return {
    useRoomSocketSync: () => {
      const [, setTick] = React.useState(0)
      socketSync.force = () => setTick((value) => value + 1)
      return socketSync.value
    },
  }
})

vi.mock('../components/player/VideoPlayer', async () => {
  const React = await import('react')
  return {
    VideoPlayer: React.forwardRef<unknown, Record<string, unknown>>(function MockVideoPlayer(
      props: Record<string, unknown>,
      ref: ForwardedRef<unknown>,
    ) {
      playerControl.props = props
      React.useImperativeHandle(ref, () => ({
        play: vi.fn(),
        pause: vi.fn(),
        seek: vi.fn(),
        getTime: () => 0,
        isPaused: () => true,
      }))
      return React.createElement('div', {
        className: 'player',
        'data-testid': 'api-room-player',
      })
    }),
  }
})

const animeSummary = makeApiAnime({
  slug: 'frieren',
  titleCn: '葬送的芙莉莲',
  airedEpisodes: 2,
  totalEpisodes: 3,
})

function makeRoomEpisode(id: string, number: number, title: string): ApiRoomSummary['episode'] {
  return {
    id,
    number,
    title,
    titleJa: null,
    durationSec: 1440,
    anime: animeSummary,
  }
}

function makeRoomSnapshot(
  options: {
    episodeId?: string
    number?: number
    title?: string
    playing?: boolean
    version?: number
    currentTime?: number
  } = {},
): ApiRoomSnapshot {
  const episodeId = options.episodeId ?? 'ep-1'
  const number = options.number ?? 1
  const title = options.title ?? '冒险的结束'
  const playing = options.playing ?? true
  const version = options.version ?? 3
  const currentTime = options.currentTime ?? 120
  const host = { id: 'u1', username: 'admin', name: 'Admin' }
  const room: ApiRoomSummary = {
    id: 'r1',
    code: 'EBG-ABCD',
    name: '芙莉莲 · 深夜补番会',
    hostId: 'u1',
    episodeId,
    status: 'OPEN',
    currentTime,
    playing,
    version,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    host,
    episode: makeRoomEpisode(episodeId, number, title),
    memberCount: 1,
  }
  const state: ApiRoomState = {
    roomId: 'r1',
    episodeId,
    hostId: 'u1',
    currentTime,
    playing,
    version,
    updatedAt: Date.now(),
    status: playing ? 'playing' : 'paused',
  }
  return {
    state,
    serverNow: Date.now(),
    members: [
      {
        userId: 'u1',
        role: 'HOST',
        joinedAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: '2026-01-01T00:00:00.000Z',
        user: host,
      },
    ],
    room,
  }
}

function makeDetail(): ApiAnimeDetail {
  return makeApiDetail({
    ...animeSummary,
    episodes: [
      makeApiEpisode({ id: 'ep-1', number: 1, title: '冒险的结束' }),
      makeApiEpisode({ id: 'ep-2', number: 2, title: '第二话' }),
      makeApiEpisode({ id: 'ep-3', number: 3, title: '未播出' }),
    ],
  })
}

function makePlayback(id: string, number: number, title: string): ApiPlaybackReady {
  return makePlaybackReady({
    episode: {
      id,
      number,
      title,
      titleJa: null,
      airDate: '2023-09-29T00:00:00.000Z',
      durationSec: 1440,
    },
    hlsUrl: `http://media.local/hls/frieren/${number}/master.m3u8`,
  })
}

function makeSyncState(
  snapshot: ApiRoomSnapshot,
  overrides: Partial<RoomSocketSync> = {},
): RoomSocketSync {
  return {
    role: 'host',
    connected: true,
    latency: 24,
    members: snapshot.members,
    messages: [
      {
        id: 'm1',
        author: '小满',
        color: '#f0b35f',
        text: '这一集好看',
        time: Date.now(),
      },
    ],
    error: null,
    room: snapshot.room,
    state: snapshot.state,
    isApplying: () => false,
    notifyPlay: vi.fn(),
    notifyPause: vi.fn(),
    notifySeek: vi.fn(),
    switchEpisode: vi.fn(() => true),
    sendChat: vi.fn(() => true),
    ...overrides,
  }
}

function updateSocketState(patch: Partial<RoomSocketSync>) {
  socketSync.value = { ...socketSync.value, ...patch }
  act(() => socketSync.force?.())
}

function renderApiRoom() {
  return render(
    <MemoryRouter initialEntries={['/rooms/r1']}>
      <Routes>
        <Route path="/rooms/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  api.joinRoom.mockReset()
  api.fetchAnimeDetail.mockReset()
  api.getPlaybackByEpisode.mockReset()
  api.saveProgress.mockReset().mockResolvedValue({})
  api.toast.mockReset()
  auth.user = { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' }
  auth.status = 'authenticated'
  auth.refresh.mockReset()
  library.saveProgress.mockReset()
  playerControl.props = null
  socketSync.force = null
  const snapshot = makeRoomSnapshot()
  socketSync.value = makeSyncState(snapshot)
  api.joinRoom.mockResolvedValue(snapshot)
  api.fetchAnimeDetail.mockResolvedValue(makeDetail())
  api.getPlaybackByEpisode.mockImplementation((episodeId: string) => {
    if (episodeId === 'ep-2') return Promise.resolve(makePlayback('ep-2', 2, '第二话'))
    if (episodeId === 'ep-3') return Promise.resolve({ ready: false, reason: 'processing' })
    return Promise.resolve(makePlayback('ep-1', 1, '冒险的结束'))
  })
})

describe('ApiRoomPage episode switching', () => {
  it('forwards loaded anime metadata with player progress', async () => {
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    const onProgress = playerControl.props?.onProgress as (
      seconds: number,
      duration: number,
    ) => void
    act(() => onProgress(30, 1440))

    expect(library.saveProgress).toHaveBeenCalledWith(
      'frieren',
      1,
      30,
      1440,
      expect.objectContaining({ status: 'airing', totalEpisodes: 3 }),
    )
    expect(api.saveProgress).toHaveBeenCalledWith(
      'ep-1',
      expect.objectContaining({ positionSec: 30, durationSec: 1440 }),
      expect.anything(),
    )
  })

  it('maps finished and upcoming room detail statuses and falls back to room totals', async () => {
    api.fetchAnimeDetail.mockResolvedValueOnce({ ...makeDetail(), status: 'FINISHED' })
    const first = renderApiRoom()
    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    let onProgress = playerControl.props?.onProgress as (seconds: number, duration: number) => void
    act(() => onProgress(30, 1440))
    expect(library.saveProgress).toHaveBeenLastCalledWith(
      'frieren',
      1,
      30,
      1440,
      expect.objectContaining({ status: 'finished' }),
    )
    first.unmount()
    library.saveProgress.mockReset()

    api.fetchAnimeDetail.mockResolvedValueOnce({ ...makeDetail(), status: 'UPCOMING' })
    const second = renderApiRoom()
    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    onProgress = playerControl.props?.onProgress as (seconds: number, duration: number) => void
    act(() => onProgress(30, 1440))
    expect(library.saveProgress).toHaveBeenLastCalledWith(
      'frieren',
      1,
      30,
      1440,
      expect.objectContaining({ status: 'upcoming' }),
    )
    second.unmount()
    library.saveProgress.mockReset()

    api.fetchAnimeDetail.mockRejectedValueOnce(new Error('detail unavailable'))
    renderApiRoom()
    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    onProgress = playerControl.props?.onProgress as (seconds: number, duration: number) => void
    act(() => onProgress(30, 1440))
    expect(library.saveProgress).toHaveBeenLastCalledWith('frieren', 1, 30, 1440, {
      totalEpisodes: 3,
    })
  })

  it('refetches playback, resets to zero, and preserves playing for a host switch', async () => {
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    await waitFor(() =>
      expect(api.getPlaybackByEpisode).toHaveBeenCalledWith('ep-1', expect.anything()),
    )
    expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 1 话')
    expect(playerControl.props?.startTime).toBe(120)
    expect(playerControl.props?.autoPlay).toBe(false)
    expect(playerControl.props?.showPoster).toBe(true)
    expect(screen.getByText('这一集好看')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))
    expect(socketSync.value.switchEpisode).toHaveBeenCalledWith('ep-2')

    const updated = makeRoomSnapshot({
      episodeId: 'ep-2',
      number: 2,
      title: '第二话',
      playing: true,
      version: 4,
      currentTime: 0,
    })
    updateSocketState({ room: updated.room, state: updated.state })

    expect(document.querySelector('.watch-head h1')).toHaveTextContent('第二话')
    expect(document.querySelector('.watch-topbar__tag')).toHaveTextContent('第 2 话')
    expect(document.querySelector('.room-chat__pinned')).toHaveTextContent('第 2 话')
    expect(document.querySelector('.watch-head__jp')).toHaveTextContent('芙莉莲 · 深夜补番会')
    expect(screen.getByText('这一集好看')).toBeInTheDocument()

    await waitFor(() =>
      expect(api.getPlaybackByEpisode).toHaveBeenCalledWith('ep-2', expect.anything()),
    )
    await waitFor(() => expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 2 话'))
    expect(screen.getByTestId('api-room-player')).toBeInTheDocument()
    expect(playerControl.props?.startTime).toBe(0)
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.showPoster).toBe(false)
  })

  it('starts playback after switching episodes from a paused room', async () => {
    const pausedSnapshot = makeRoomSnapshot({ playing: false })
    api.joinRoom.mockResolvedValue(pausedSnapshot)
    socketSync.value = makeSyncState(pausedSnapshot)
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    expect(playerControl.props?.autoPlay).toBe(false)
    expect(playerControl.props?.showPoster).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))

    const updated = makeRoomSnapshot({
      episodeId: 'ep-2',
      number: 2,
      title: '第二话',
      playing: true,
      version: 4,
      currentTime: 0,
    })
    updateSocketState({ room: updated.room, state: updated.state })

    await waitFor(() => expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 2 话'))
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.showPoster).toBe(false)
    expect(playerControl.props?.startTime).toBe(0)
  })

  it('treats the room host as controller while the socket is still connecting', async () => {
    socketSync.value = makeSyncState(makeRoomSnapshot(), { role: 'connecting' })
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))

    expect(api.toast).not.toHaveBeenCalledWith('只有房主或联合主持可以切换集数', 'info')
    expect(socketSync.value.switchEpisode).toHaveBeenCalledWith('ep-2')
  })

  it('allows a co-host member to switch while the socket role is not ready', async () => {
    auth.user = { id: 'u2', username: 'cohost', name: 'Co-host', role: 'MEMBER' }
    const snapshot = makeRoomSnapshot()
    snapshot.members.push({
      userId: 'u2',
      role: 'CO_HOST',
      joinedAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      user: { id: 'u2', username: 'cohost', name: 'Co-host' },
    })
    api.joinRoom.mockResolvedValue(snapshot)
    socketSync.value = makeSyncState(snapshot, {
      role: 'connecting',
      members: snapshot.members,
    })
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))

    expect(api.toast).not.toHaveBeenCalledWith('只有房主或联合主持可以切换集数', 'info')
    expect(socketSync.value.switchEpisode).toHaveBeenCalledWith('ep-2')
  })

  it('denies guests with the exact toast and does not emit', async () => {
    auth.user = { id: 'u2', username: 'guest', name: 'Guest', role: 'MEMBER' }
    const snapshot = makeRoomSnapshot()
    api.joinRoom.mockResolvedValue(snapshot)
    socketSync.value = makeSyncState(snapshot, { role: 'guest' })
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))

    expect(api.toast).toHaveBeenCalledWith('只有房主或联合主持可以切换集数', 'info')
    expect(socketSync.value.switchEpisode).not.toHaveBeenCalled()
    expect(document.querySelector('.watch-head h1')).toHaveTextContent('冒险的结束')
  })

  it('shows a connection toast when the host switch cannot be emitted', async () => {
    socketSync.value = makeSyncState(makeRoomSnapshot(), {
      switchEpisode: vi.fn(() => false),
    })
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))

    expect(api.toast).toHaveBeenCalledWith('房间连接中，请稍后再试', 'info')
  })

  it('shows the waiting gate for an unavailable target episode', async () => {
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /未播出/ }))
    expect(socketSync.value.switchEpisode).toHaveBeenCalledWith('ep-3')

    const updated = makeRoomSnapshot({
      episodeId: 'ep-3',
      number: 3,
      title: '未播出',
      playing: true,
      version: 4,
      currentTime: 0,
    })
    updateSocketState({ room: updated.room, state: updated.state })

    expect(await screen.findByText('这一集还在下载或转码')).toBeInTheDocument()
    expect(document.querySelector('.player-gate')).toBeInTheDocument()
    expect(screen.queryByTestId('api-room-player')).not.toBeInTheDocument()
    expect(document.querySelector('.watch-head h1')).toHaveTextContent('未播出')
    expect(document.querySelector('.room-chat__pinned')).toHaveTextContent('第 3 话')
  })

  it('shows a failed playback error for the target episode', async () => {
    api.getPlaybackByEpisode.mockImplementation((episodeId: string) => {
      if (episodeId === 'ep-2') {
        return Promise.resolve({ ready: false, reason: 'failed', error: 'ffmpeg failed' })
      }
      return Promise.resolve(makePlayback('ep-1', 1, '冒险的结束'))
    })
    renderApiRoom()

    expect(await screen.findByTestId('api-room-player')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /第二话/ }))
    const updated = makeRoomSnapshot({
      episodeId: 'ep-2',
      number: 2,
      title: '第二话',
      version: 4,
      currentTime: 0,
    })
    updateSocketState({ room: updated.room, state: updated.state })

    expect(await screen.findByText('ffmpeg failed')).toBeInTheDocument()
    expect(screen.queryByTestId('api-room-player')).not.toBeInTheDocument()
  })

  it('surfaces playback fetch failures and refreshes an expired session', async () => {
    api.getPlaybackByEpisode.mockRejectedValueOnce(new ApiError(401, '播放源读取失败', null))
    renderApiRoom()

    expect(await screen.findByText('播放源读取失败')).toBeInTheDocument()
    expect(auth.refresh).toHaveBeenCalled()
    expect(document.querySelector('.player-gate')).toBeInTheDocument()
  })

  it('surfaces join failures and refreshes an expired session', async () => {
    api.joinRoom.mockRejectedValueOnce(new ApiError(401, '会话已过期', null))
    renderApiRoom()

    expect(await screen.findByText('无法加入放映室')).toBeInTheDocument()
    expect(screen.getByText('会话已过期')).toBeInTheDocument()
    expect(auth.refresh).toHaveBeenCalled()
  })
})
