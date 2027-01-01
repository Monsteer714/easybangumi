import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryPage } from './HistoryPage'
import { getProgressHistory } from '../api/library'
import { ApiError } from '../api/client'
import type { ApiProgressHistoryItem, ApiProgressHistoryPage } from '../api/types'
import type { Anime, ProgressEntry } from '../types'
import { makeAnime, makeProgress } from '../test/factories'

const auth = vi.hoisted(() => ({
  status: 'anonymous' as 'anonymous' | 'authenticated' | 'loading' | 'unavailable',
  refresh: vi.fn(),
}))

const library = vi.hoisted(() => ({
  progress: [] as ProgressEntry[],
}))

const catalog = vi.hoisted(() => ({
  items: [] as Anime[],
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => auth,
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => library,
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => catalog,
}))

vi.mock('../api/library', () => ({
  getProgressHistory: vi.fn(),
}))

const getHistoryMock = vi.mocked(getProgressHistory)

function apiItem(overrides: Partial<ApiProgressHistoryItem> = {}): ApiProgressHistoryItem {
  return {
    episodeId: 'ep-1',
    positionSec: 300,
    durationSec: 1440,
    completed: false,
    updatedAt: new Date().toISOString(),
    episode: {
      id: 'ep-1',
      animeId: 'anime-1',
      number: 3,
      title: null,
      titleJa: null,
      durationSec: 1440,
    },
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: '/covers/frieren.jpg',
      bannerCoverPath: '/banners/frieren.jpg',
    },
    ...overrides,
  }
}

function renderHistory() {
  return render(
    <MemoryRouter>
      <HistoryPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  auth.status = 'anonymous'
  library.progress = []
  catalog.items = []
  getHistoryMock.mockReset()
})

describe('HistoryPage local mode', () => {
  it('groups local progress by day and renders progress, badges, and watch links', () => {
    const now = Date.now()
    catalog.items = [
      makeAnime({
        slug: 'frieren',
        title: '葬送的芙莉莲',
        bannerCover: '/banners/frieren.jpg',
        episodes: [],
      }),
      makeAnime({
        slug: 'other',
        title: '另一部番',
        bannerCover: undefined,
        cover: '/covers/other.jpg',
        episodes: [],
      }),
    ]
    library.progress = [
      makeProgress({
        slug: 'frieren',
        episode: 3,
        seconds: 720,
        duration: 1440,
        updatedAt: now - 60_000,
      }),
      makeProgress({
        slug: 'other',
        episode: 12,
        seconds: 1296,
        duration: 1440,
        updatedAt: now - 86_400_000,
      }),
    ]

    renderHistory()

    const first = screen.getByRole('link', { name: /葬送的芙莉莲/ })
    expect(first).toHaveAttribute('href', '/watch/frieren/3')
    expect(first).toHaveTextContent('看到 12:00')
    expect(first.querySelector('img')).toHaveAttribute('src', '/banners/frieren.jpg')

    const second = screen.getByRole('link', { name: /另一部番/ })
    expect(second).toHaveAttribute('href', '/watch/other/12')
    expect(second).toHaveTextContent('已看完')
    expect(second.querySelector('img')).toHaveAttribute('src', '/covers/other.jpg')

    expect(screen.getByRole('heading', { name: '今天' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '昨天' })).toBeInTheDocument()
    expect(getHistoryMock).not.toHaveBeenCalled()
  })

  it('filters local history by title after the search debounce', async () => {
    const now = Date.now()
    catalog.items = [
      makeAnime({ slug: 'frieren', title: '葬送的芙莉莲', episodes: [] }),
      makeAnime({
        slug: 'other',
        title: '另一部番',
        titleJa: '別のアニメ',
        titleRomaji: 'Betsu no Anime',
        episodes: [],
      }),
    ]
    library.progress = [
      makeProgress({ slug: 'frieren', episode: 1, updatedAt: now }),
      makeProgress({ slug: 'other', episode: 2, updatedAt: now - 1000 }),
    ]

    renderHistory()
    expect(screen.getByRole('link', { name: /另一部番/ })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索观看历史' }), {
      target: { value: 'sousou' },
    })

    await waitFor(
      () => {
        expect(screen.queryByRole('link', { name: /另一部番/ })).not.toBeInTheDocument()
      },
      { timeout: 1500 },
    )
    expect(screen.getByRole('link', { name: /葬送的芙莉莲/ })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索观看历史' }), {
      target: { value: '不存在' },
    })

    expect(
      await screen.findByRole('heading', { name: '没有找到匹配的观看记录' }, { timeout: 1500 }),
    ).toBeInTheDocument()
  })

  it('collapses local progress to the last watched episode per anime', () => {
    const now = Date.now()
    catalog.items = [makeAnime({ slug: 'frieren', title: '葬送的芙莉莲', episodes: [] })]
    library.progress = [
      makeProgress({ slug: 'frieren', episode: 1, seconds: 1440, updatedAt: now - 3000 }),
      makeProgress({ slug: 'frieren', episode: 3, seconds: 600, updatedAt: now - 1000 }),
      makeProgress({ slug: 'frieren', episode: 2, seconds: 1440, updatedAt: now - 2000 }),
    ]

    renderHistory()

    const cards = screen.getAllByRole('link', { name: /葬送的芙莉莲/ })
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveAttribute('href', '/watch/frieren/3')
    expect(cards[0]).toHaveTextContent('第 3 话')
    expect(cards[0]).toHaveTextContent('看到 10:00')
    expect(screen.queryByText(/第 1 话/)).not.toBeInTheDocument()
    expect(screen.queryByText(/第 2 话/)).not.toBeInTheDocument()
  })

  it('prefers the higher episode when updatedAt timestamps tie', () => {
    const now = Date.now()
    catalog.items = [makeAnime({ slug: 'frieren', title: '葬送的芙莉莲', episodes: [] })]
    library.progress = [
      makeProgress({ slug: 'frieren', episode: 4, updatedAt: now }),
      makeProgress({ slug: 'frieren', episode: 5, updatedAt: now }),
      makeProgress({ slug: 'frieren', episode: 2, updatedAt: now }),
    ]

    renderHistory()

    const cards = screen.getAllByRole('link', { name: /葬送的芙莉莲/ })
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveAttribute('href', '/watch/frieren/5')
  })

  it('shows the empty state without local progress and loads more local anime', async () => {
    const empty = renderHistory()
    expect(screen.getByRole('heading', { name: '还没有观看记录' })).toBeInTheDocument()
    empty.unmount()

    const now = Date.now()
    catalog.items = Array.from({ length: 25 }, (_, index) =>
      makeAnime({ slug: `anime-${index}`, title: `番剧 ${index}`, episodes: [] }),
    )
    library.progress = Array.from({ length: 25 }, (_, index) =>
      makeProgress({
        slug: `anime-${index}`,
        episode: index + 1,
        updatedAt: now - index * 1000,
      }),
    )

    renderHistory()

    expect(document.querySelectorAll('.history-card')).toHaveLength(20)
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    expect(document.querySelectorAll('.history-card')).toHaveLength(25)
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
  })
})

describe('HistoryPage authenticated mode', () => {
  beforeEach(() => {
    auth.status = 'authenticated'
  })

  it('loads server history, searches with q, and appends the next cursor page', async () => {
    const olderItem = apiItem({
      episodeId: 'ep-2',
      episode: {
        id: 'ep-2',
        animeId: 'anime-2',
        number: 7,
        title: '第二集',
        titleJa: null,
        durationSec: 1440,
      },
      anime: {
        id: 'anime-2',
        slug: 'other',
        titleCn: '另一部番',
        titleJa: '別のアニメ',
        titleRomaji: null,
        coverPath: '/covers/other.jpg',
        bannerCoverPath: null,
      },
      updatedAt: new Date(Date.now() - 86_400_000).toISOString(),
    })
    const firstPage: ApiProgressHistoryPage = { items: [apiItem()], nextCursor: 'cursor-1' }
    const secondPage: ApiProgressHistoryPage = { items: [olderItem], nextCursor: null }
    getHistoryMock.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(secondPage)

    renderHistory()

    const first = await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    expect(first).toHaveAttribute('href', '/watch/frieren/3')
    expect(getHistoryMock).toHaveBeenCalledWith(
      { q: undefined, limit: 20 },
      expect.any(AbortSignal),
    )
    expect(screen.queryByRole('link', { name: /另一部番/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    const second = await screen.findByRole('link', { name: /另一部番/ })
    expect(second).toHaveAttribute('href', '/watch/other/7')
    expect(getHistoryMock).toHaveBeenLastCalledWith({
      q: undefined,
      cursor: 'cursor-1',
      limit: 20,
    })
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()

    const nextItem = apiItem({
      episodeId: 'ep-9',
      episode: { ...apiItem().episode, id: 'ep-9', number: 9 },
    })
    getHistoryMock.mockResolvedValueOnce({ items: [nextItem], nextCursor: null })

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索观看历史' }), {
      target: { value: ' 芙莉莲 ' },
    })

    await waitFor(
      () => {
        expect(getHistoryMock).toHaveBeenLastCalledWith(
          { q: '芙莉莲', limit: 20 },
          expect.any(AbortSignal),
        )
      },
      { timeout: 1500 },
    )
    const searched = await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    expect(searched).toHaveAttribute('href', '/watch/frieren/9')
  })

  it('shows an error state and retries the request', async () => {
    getHistoryMock
      .mockRejectedValueOnce(new ApiError(500, 'boom', null))
      .mockResolvedValueOnce({ items: [apiItem()], nextCursor: null })

    renderHistory()

    expect(await screen.findByText('观看历史加载失败，请稍后重试。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('link', { name: /葬送的芙莉莲/ })).toBeInTheDocument()
    expect(getHistoryMock).toHaveBeenCalledTimes(2)
  })

  it('reports an expired session on 401', async () => {
    getHistoryMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized', null))

    renderHistory()

    expect(await screen.findByText('登录状态已失效，请重新登录。')).toBeInTheDocument()
  })
})
