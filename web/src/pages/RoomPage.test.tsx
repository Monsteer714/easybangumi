import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ForwardedRef } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomPage } from './RoomPage'
import type { RemoteEpisodeEvent } from '../lib/useRoomSync'
import { makeAnime, makeEpisode } from '../test/factories'

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

const library = vi.hoisted(() => ({
  saveProgress: vi.fn(),
}))

const toast = vi.hoisted(() => ({ toast: vi.fn() }))

const roomSync = vi.hoisted(() => ({
  role: 'host' as 'host' | 'guest' | 'solo' | 'connecting',
  messages: [] as Array<{
    id: string
    author: string
    color: string
    text: string
    time: number
    self?: boolean
  }>,
  onRemoteEpisode: null as ((event: RemoteEpisodeEvent) => void) | null,
  notifyEpisode: vi.fn(),
  notifyPlay: vi.fn(),
  notifyPause: vi.fn(),
  notifySeek: vi.fn(),
  sendChat: vi.fn(),
}))

const playerControl = vi.hoisted(() => ({
  paused: false,
  props: null as Record<string, unknown> | null,
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  getTime: vi.fn(() => 42),
}))

vi.mock('../lib/runtime', () => ({ DEMO_MODE: true }))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({ items: catalog.items }),
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({ saveProgress: library.saveProgress }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: toast.toast }),
}))

vi.mock('../lib/useRoomSync', () => ({
  useRoomSync: (
    _roomId: string,
    _playerRef: unknown,
    _seedMessages: unknown,
    onRemoteEpisode?: (event: RemoteEpisodeEvent) => void,
  ) => {
    roomSync.onRemoteEpisode = onRemoteEpisode ?? null
    return {
      role: roomSync.role,
      latency: 24,
      messages: roomSync.messages,
      isApplying: () => false,
      notifyPlay: roomSync.notifyPlay,
      notifyPause: roomSync.notifyPause,
      notifySeek: roomSync.notifySeek,
      notifyEpisode: roomSync.notifyEpisode,
      sendChat: roomSync.sendChat,
    }
  },
}))

vi.mock('../components/player/VideoPlayer', async () => {
  const React = await import('react')
  return {
    VideoPlayer: React.forwardRef<unknown, Record<string, unknown>>(function MockVideoPlayer(
      props: Record<string, unknown>,
      ref: ForwardedRef<unknown>,
    ) {
      playerControl.props = props
      React.useImperativeHandle(ref, () => ({
        play: () => playerControl.play(),
        pause: () => playerControl.pause(),
        seek: (time: number) => playerControl.seek(time),
        getTime: () => playerControl.getTime(),
        isPaused: () => playerControl.paused,
      }))
      return React.createElement('div', {
        className: 'player',
        'data-testid': 'room-video-player',
      })
    }),
  }
})

function renderRoom() {
  return render(
    <MemoryRouter initialEntries={['/rooms/frieren-night']}>
      <Routes>
        <Route path="/rooms/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

function clickEpisode(label: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: label }))
}

beforeEach(() => {
  catalog.items = [
    makeAnime({
      slug: 'frieren',
      title: '葬送的芙莉莲',
      airedEpisodes: 12,
      totalEpisodes: 0,
      episodes: [
        makeEpisode({ number: 11, title: '前夜' }),
        makeEpisode({ number: 12, title: '启程之章' }),
        makeEpisode({ number: 13, title: '未播出' }),
      ],
    }),
  ]
  library.saveProgress.mockReset()
  toast.toast.mockReset()
  roomSync.role = 'host'
  roomSync.onRemoteEpisode = null
  roomSync.messages = [
    {
      id: 'system-1',
      author: '系统',
      color: '#8d94a6',
      text: '欢迎来到放映室',
      time: Date.now(),
    },
    {
      id: 'self-1',
      author: '阿屿',
      color: '#ff7aa8',
      text: '这一集好看',
      time: Date.now(),
      self: true,
    },
    {
      id: 'other-1',
      author: '小满',
      color: '#f0b35f',
      text: '准备好了',
      time: Date.now(),
    },
  ]
  roomSync.notifyEpisode.mockReset()
  roomSync.notifyPlay.mockReset()
  roomSync.notifyPause.mockReset()
  roomSync.notifySeek.mockReset()
  roomSync.sendChat.mockReset()
  roomSync.sendChat.mockReturnValue(true)
  playerControl.paused = false
  playerControl.props = null
  playerControl.play.mockReset()
  playerControl.pause.mockReset()
  playerControl.seek.mockReset()
  playerControl.getTime.mockReset().mockReturnValue(42)
  window.localStorage.clear()
})

describe('RoomPage demo layout', () => {
  it('uses the shared watch layout with episode list and chat in the aside', () => {
    renderRoom()

    const page = document.querySelector('.room-page')
    expect(page).toHaveClass('watch-page')
    expect(document.querySelector('.watch-layout')).toBeInTheDocument()
    expect(document.querySelector('.room-stage')).not.toBeInTheDocument()

    const main = document.querySelector('.watch-main')
    expect(main?.querySelector('.room-player')).toContainElement(
      screen.getByTestId('room-video-player'),
    )

    const aside = document.querySelector('.watch-aside')
    expect(aside?.querySelector('.watch-eps')).toBeInTheDocument()
    expect(aside?.querySelector('.room-chat')).toBeInTheDocument()
    expect(aside?.querySelector('.watch-eps__head')).toHaveTextContent('12 / 12 话')
    expect(aside?.querySelector('.watch-ep.is-active')).toHaveTextContent('启程之章')
    expect(aside?.querySelector('.watch-ep.is-locked')).toHaveTextContent('未播出')
    expect(aside?.querySelector('button.watch-ep')).toHaveTextContent('前夜')
    expect(aside?.querySelector('a.watch-ep')).not.toBeInTheDocument()
    expect(aside?.querySelectorAll('.chat-message')).toHaveLength(3)
    expect(aside?.querySelector('.chat-message.is-system')).toHaveTextContent('欢迎来到放映室')
    expect(aside?.querySelector('.chat-message.is-self')).toHaveTextContent('这一集好看')
  })

  it('sends chat messages from the demo room composer', () => {
    renderRoom()

    const input = screen.getByLabelText('发送聊天消息')
    const form = input.closest('form')
    if (!form) throw new Error('chat form not found')
    const button = form.querySelector('button[type="submit"]')
    if (!button) throw new Error('chat submit button not found')

    expect(button).toBeDisabled()
    fireEvent.change(input, { target: { value: '一起看' } })
    expect(button).toBeEnabled()
    fireEvent.submit(form)

    expect(roomSync.sendChat).toHaveBeenCalledWith('一起看')
    expect(input).toHaveValue('')
  })
})

describe('RoomPage demo episode switching', () => {
  it('lets the host switch episodes without leaving the room or resetting chat', () => {
    renderRoom()

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('芙莉莲 · 深夜补番会')
    expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 12 话')
    expect(playerControl.props?.autoPlay).toBe(false)
    expect(playerControl.props?.showPoster).toBe(true)

    clickEpisode(/前夜/)

    expect(roomSync.notifyEpisode).toHaveBeenCalledWith(11, true)
    expect(playerControl.seek).toHaveBeenCalledWith(0)
    expect(playerControl.play).toHaveBeenCalled()
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.showPoster).toBe(false)
    expect(document.querySelector('.watch-ep.is-active')).toHaveTextContent('前夜')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('芙莉莲 · 深夜补番会')
    expect(document.querySelector('.room-title-row__main p')).toHaveTextContent('第 11 话')
    expect(document.querySelector('.room-topbar__link')).toHaveAttribute(
      'href',
      '/watch/frieren/11',
    )
    expect(document.querySelector('.room-chat__pinned')).toHaveTextContent('第 11 话')
    expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 11 话')
    expect(playerControl.props?.startTime).toBe(0)
    expect(document.querySelectorAll('.chat-message')).toHaveLength(3)
    expect(document.querySelector('.chat-message.is-system')).toHaveTextContent('欢迎来到放映室')
    expect(window.localStorage.getItem('fanyu.room.episode.frieren-night')).toBe('11')
  })

  it('starts playback when a paused host switches episodes', () => {
    playerControl.paused = true
    renderRoom()

    expect(playerControl.props?.autoPlay).toBe(false)
    expect(playerControl.props?.showPoster).toBe(true)

    clickEpisode(/前夜/)

    expect(roomSync.notifyEpisode).toHaveBeenCalledWith(11, true)
    expect(playerControl.seek).toHaveBeenCalledWith(0)
    expect(playerControl.play).toHaveBeenCalled()
    expect(playerControl.pause).not.toHaveBeenCalled()
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.showPoster).toBe(false)
  })

  it('denies episode switching to guests with a toast', () => {
    roomSync.role = 'guest'
    renderRoom()

    clickEpisode(/前夜/)

    expect(toast.toast).toHaveBeenCalledWith('只有房主或联合主持可以切换集数', 'info')
    expect(roomSync.notifyEpisode).not.toHaveBeenCalled()
    expect(document.querySelector('.watch-ep.is-active')).toHaveTextContent('启程之章')
    expect(playerControl.seek).not.toHaveBeenCalled()
  })

  it('shows the waiting gate for an unaired episode and keeps playing intent when returning', () => {
    renderRoom()

    clickEpisode(/未播出/)

    expect(roomSync.notifyEpisode).toHaveBeenCalledWith(13, true)
    expect(screen.queryByTestId('room-video-player')).not.toBeInTheDocument()
    expect(screen.getByText('这一集尚未播出')).toBeInTheDocument()
    expect(document.querySelector('.watch-ep.is-active.is-locked')).toHaveTextContent('未播出')
    expect(document.querySelector('.room-chat__pinned')).toHaveTextContent('第 13 话')
    expect(document.querySelector('.room-title-row__main p')).toHaveTextContent('第 13 话')

    clickEpisode(/前夜/)

    expect(roomSync.notifyEpisode).toHaveBeenLastCalledWith(11, true)
    expect(screen.getByTestId('room-video-player')).toBeInTheDocument()
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.startTime).toBe(0)
    expect(document.querySelector('.watch-ep.is-active')).toHaveTextContent('前夜')
  })

  it('restores a persisted episode after refresh', () => {
    window.localStorage.setItem('fanyu.room.episode.frieren-night', '11')
    renderRoom()

    expect(document.querySelector('.watch-ep.is-active')).toHaveTextContent('前夜')
    expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 11 话')
  })

  it('forwards demo player events and progress to sync and library', () => {
    renderRoom()
    const props = playerControl.props
    if (!props) throw new Error('player props not captured')
    const onPlay = props.onPlay as () => void
    const onPause = props.onPause as () => void
    const onSeeked = props.onSeeked as (time: number) => void
    const onProgress = props.onProgress as (seconds: number, duration: number) => void

    act(() => onPlay())
    act(() => onSeeked(12))
    act(() => onPause())
    act(() => onProgress(30, 1440))

    expect(roomSync.notifyPlay).toHaveBeenCalled()
    expect(roomSync.notifySeek).toHaveBeenCalledWith(12)
    expect(roomSync.notifyPause).toHaveBeenCalled()
    expect(library.saveProgress).toHaveBeenCalledWith(
      'frieren',
      12,
      30,
      1440,
      expect.objectContaining({ slug: 'frieren' }),
    )
  })

  it('auto-plays a remote episode switch even when the previous room was paused', () => {
    renderRoom()
    const onRemoteEpisode = roomSync.onRemoteEpisode
    if (!onRemoteEpisode) throw new Error('remote episode handler not captured')

    act(() => onRemoteEpisode({ episode: 11, time: 0, playing: false }))

    expect(roomSync.notifyEpisode).not.toHaveBeenCalled()
    expect(playerControl.seek).toHaveBeenCalledWith(0)
    expect(playerControl.play).toHaveBeenCalled()
    expect(playerControl.pause).not.toHaveBeenCalled()
    expect(playerControl.props?.autoPlay).toBe(true)
    expect(playerControl.props?.showPoster).toBe(false)
    expect(document.querySelector('.watch-ep.is-active')).toHaveTextContent('前夜')
    expect(document.querySelector('.room-chat__pinned')).toHaveTextContent('第 11 话')
    expect(document.querySelector('.room-title-row__main p')).toHaveTextContent('第 11 话')
    expect(playerControl.props?.title).toBe('葬送的芙莉莲 · 第 11 话')
  })
})
