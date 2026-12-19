import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomPage } from './RoomPage'
import { makeAnime, makeEpisode } from '../test/factories'

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

const library = vi.hoisted(() => ({
  saveProgress: vi.fn(),
}))

const toast = vi.hoisted(() => ({ toast: vi.fn() }))

const roomSync = vi.hoisted(() => ({
  messages: [] as Array<{
    id: string
    author: string
    color: string
    text: string
    time: number
    self?: boolean
  }>,
  sendChat: vi.fn(),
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
  useRoomSync: () => ({
    role: 'host',
    latency: 24,
    messages: roomSync.messages,
    isApplying: () => false,
    notifyPlay: vi.fn(),
    notifyPause: vi.fn(),
    notifySeek: vi.fn(),
    sendChat: roomSync.sendChat,
  }),
}))

vi.mock('../components/player/VideoPlayer', () => ({
  VideoPlayer: () => <div className="player" data-testid="room-video-player" />,
}))

function renderRoom() {
  return render(
    <MemoryRouter initialEntries={['/rooms/frieren-night']}>
      <Routes>
        <Route path="/rooms/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  )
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
  roomSync.sendChat.mockReset()
  roomSync.sendChat.mockReturnValue(true)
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
    expect(aside?.querySelector('a.watch-ep')).toHaveAttribute('href', '/watch/frieren/11')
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
