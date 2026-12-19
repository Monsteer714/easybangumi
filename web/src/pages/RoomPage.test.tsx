import { render, screen } from '@testing-library/react'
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
    messages: [],
    isApplying: () => false,
    notifyPlay: vi.fn(),
    notifyPause: vi.fn(),
    notifySeek: vi.fn(),
    sendChat: vi.fn(() => true),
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
      airedEpisodes: 1,
      totalEpisodes: 1,
      episodes: [makeEpisode({ number: 1, title: '启程之章' })],
    }),
  ]
  library.saveProgress.mockReset()
  toast.toast.mockReset()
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
  })
})
