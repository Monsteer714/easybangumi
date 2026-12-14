import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AnimePage } from './AnimePage'
import { makeAnime, makeEpisode } from '../test/factories'
import type { ProgressEntry } from '../types'

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

const library = vi.hoisted(() => ({
  followed: false,
  progress: null as ProgressEntry | null,
  watched: false,
  toggleFollow: vi.fn(() => true),
  setStatus: vi.fn(),
}))

const catalogApi = vi.hoisted(() => ({
  getAnime: vi.fn(),
}))

const toast = vi.hoisted(() => vi.fn())

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({ items: catalog.items }),
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    isFollowed: () => library.followed,
    toggleFollow: library.toggleFollow,
    latestProgress: () => library.progress,
    isEpisodeWatched: () => library.watched,
    entryFor: () => undefined,
    setStatus: library.setStatus,
  }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast }),
}))

vi.mock('../api/catalog', () => catalogApi)

function renderAnime(path = '/anime/frieren') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/anime/:slug" element={<AnimePage />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  catalog.items = [makeAnime()]
  catalogApi.getAnime.mockReset()
  catalogApi.getAnime.mockRejectedValue(new Error('detail unavailable'))
  library.followed = false
  library.progress = null
  library.watched = false
  library.toggleFollow.mockReset().mockReturnValue(true)
  library.setStatus.mockReset()
  toast.mockReset()
})

describe('AnimePage', () => {
  it('renders the catalog fallback while the detail API is unavailable', async () => {
    renderAnime()

    expect(await screen.findByText('葬送的芙莉莲')).toBeInTheDocument()
    expect(screen.getByText('观看最新 第 12 话')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '追番' })).toBeInTheDocument()
  })

  it('shows a not-found state when neither catalog nor detail has the anime', async () => {
    catalog.items = []

    renderAnime('/anime/missing')

    expect(await screen.findByText('番剧不存在')).toBeInTheDocument()
  })

  it('toggles follow and reports the result', async () => {
    renderAnime()
    await screen.findByText('葬送的芙莉莲')

    await userEvent.click(screen.getByRole('button', { name: '追番' }))

    expect(library.toggleFollow).toHaveBeenCalledWith('frieren')
    expect(toast).toHaveBeenCalledWith('已将《葬送的芙莉莲》加入追番')
  })

  it('marks episodes after the aired count as locked', async () => {
    catalog.items = [
      makeAnime({
        airedEpisodes: 1,
        episodes: [
          makeEpisode({ number: 1, title: '第 1 话' }),
          makeEpisode({ number: 2, title: '第 2 话' }),
          makeEpisode({ number: 3, title: '第 3 话' }),
        ],
      }),
    ]

    renderAnime()

    expect(await screen.findAllByText('未播出')).toHaveLength(2)
    expect(screen.getByText('第 1 话')).toBeInTheDocument()
  })
})
