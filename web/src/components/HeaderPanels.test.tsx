import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityPreviewPanel } from './ActivityPreviewPanel'
import { HeaderHoverPanel } from './HeaderHoverPanel'
import { HistoryPreviewPanel } from './HistoryPreviewPanel'
import { getAnimeUpdates } from '../api/catalog'
import { getProgressHistory } from '../api/library'
import type { ApiAnimeUpdateItem, ApiProgressHistoryItem } from '../api/types'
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

vi.mock('../api/catalog', () => ({
  getAnimeUpdates: vi.fn(),
}))

const getHistoryMock = vi.mocked(getProgressHistory)
const getUpdatesMock = vi.mocked(getAnimeUpdates)

function renderPanel() {
  return render(
    <MemoryRouter>
      <HistoryPreviewPanel />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  auth.status = 'anonymous'
  library.progress = []
  catalog.items = []
  getHistoryMock.mockReset()
  getUpdatesMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('HeaderHoverPanel', () => {
  it('opens on hover, keeps open through the close delay, and closes after mouse leave', () => {
    vi.useFakeTimers()
    render(
      <MemoryRouter>
        <HeaderHoverPanel to="/history" label="观看历史" icon={<span>icon</span>}>
          <p>面板内容</p>
        </HeaderHoverPanel>
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: '观看历史' })
    expect(link).toHaveAttribute('href', '/history')
    expect(link).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: '观看历史预览' })).not.toBeInTheDocument()

    const wrap = link.parentElement!
    fireEvent.mouseEnter(wrap)
    expect(link).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('region', { name: '观看历史预览' })).toHaveTextContent('面板内容')

    fireEvent.mouseLeave(wrap)
    act(() => vi.advanceTimersByTime(100))
    expect(screen.getByRole('region', { name: '观看历史预览' })).toBeInTheDocument()

    fireEvent.mouseEnter(wrap)
    act(() => vi.advanceTimersByTime(200))
    expect(screen.getByRole('region', { name: '观看历史预览' })).toBeInTheDocument()

    fireEvent.mouseLeave(wrap)
    act(() => vi.advanceTimersByTime(150))
    expect(screen.queryByRole('region', { name: '观看历史预览' })).not.toBeInTheDocument()
    expect(link).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens on keyboard focus and closes with Escape', () => {
    render(
      <MemoryRouter>
        <HeaderHoverPanel to="/history" label="观看历史" icon={<span>icon</span>}>
          <p>面板内容</p>
        </HeaderHoverPanel>
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: '观看历史' })
    fireEvent.focus(link)
    expect(screen.getByRole('region', { name: '观看历史预览' })).toBeInTheDocument()

    fireEvent.keyDown(link.parentElement!, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '观看历史预览' })).not.toBeInTheDocument()
  })
})

describe('HistoryPreviewPanel', () => {
  it('shows local history grouped into 今天 / 昨天 / 更早 with a link to all history', () => {
    const now = Date.now()
    catalog.items = [makeAnime({ slug: 'frieren', title: '葬送的芙莉莲', episodes: [] })]
    library.progress = [
      makeProgress({ slug: 'frieren', episode: 1, updatedAt: now - 60_000 }),
      makeProgress({ slug: 'frieren', episode: 2, updatedAt: now - 86_400_000 }),
      makeProgress({ slug: 'frieren', episode: 3, updatedAt: now - 5 * 86_400_000 }),
    ]

    renderPanel()

    expect(screen.getByText('今天')).toBeInTheDocument()
    expect(screen.getByText('昨天')).toBeInTheDocument()
    expect(screen.getByText('更早')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /第 3 话/ })).toHaveAttribute(
      'href',
      '/watch/frieren/3',
    )
    expect(screen.getByRole('link', { name: '查看全部观看历史' })).toHaveAttribute(
      'href',
      '/history',
    )
    expect(getHistoryMock).not.toHaveBeenCalled()
  })

  it('shows the empty state without local progress', () => {
    renderPanel()
    expect(screen.getByText('暂无观看历史')).toBeInTheDocument()
  })

  it('fetches the latest six records when authenticated', async () => {
    auth.status = 'authenticated'
    const item: ApiProgressHistoryItem = {
      episodeId: 'ep-1',
      positionSec: 300,
      durationSec: 1440,
      completed: false,
      updatedAt: new Date().toISOString(),
      episode: {
        id: 'ep-1',
        animeId: 'anime-1',
        number: 4,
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
    }
    getHistoryMock.mockResolvedValue({ items: [item], nextCursor: null })

    renderPanel()

    expect(screen.getByText('加载中…')).toBeInTheDocument()
    const row = await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    expect(row).toHaveAttribute('href', '/watch/frieren/4')
    expect(row).toHaveTextContent('第 4 话')
    expect(getHistoryMock).toHaveBeenCalledWith({ limit: 6 }, expect.any(AbortSignal))
  })

  it('shows an error message when the preview request fails', async () => {
    auth.status = 'authenticated'
    getHistoryMock.mockRejectedValue(new Error('network'))

    renderPanel()

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('加载失败，请稍后重试')
    })
    expect(screen.getByRole('link', { name: '查看全部观看历史' })).toHaveAttribute(
      'href',
      '/history',
    )
  })
})

describe('ActivityPreviewPanel', () => {
  const updateItem = (): ApiAnimeUpdateItem => ({
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: '/covers/frieren.jpg',
      bannerCoverPath: '/banners/frieren.jpg',
      year: 2026,
      season: '秋',
      totalEpisodes: 12,
      airedEpisodes: 4,
    },
    episode: {
      id: 'ep-4',
      animeId: 'anime-1',
      number: 4,
      title: null,
      titleJa: null,
      durationSec: 1440,
    },
    day: '2027-01-01',
    readyAt: new Date().toISOString(),
  })

  function renderActivityPanel() {
    return render(
      <MemoryRouter>
        <ActivityPreviewPanel />
      </MemoryRouter>,
    )
  }

  it('fetches the latest six updates and links to the watch page and /activity', async () => {
    getUpdatesMock.mockResolvedValue({ items: [updateItem()], nextCursor: null })

    renderActivityPanel()

    expect(screen.getByText('加载中…')).toBeInTheDocument()
    const row = await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    expect(row).toHaveAttribute('href', '/watch/frieren/4')
    expect(row).toHaveTextContent('更新至 第 4 话')
    expect(screen.getByRole('link', { name: '查看全部动态' })).toHaveAttribute('href', '/activity')
    expect(getUpdatesMock).toHaveBeenCalledWith({ limit: 6 }, { signal: expect.any(AbortSignal) })
  })

  it('shows the empty state without updates', async () => {
    getUpdatesMock.mockResolvedValue({ items: [], nextCursor: null })

    renderActivityPanel()

    expect(await screen.findByText('暂无动态')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看全部动态' })).toHaveAttribute('href', '/activity')
  })

  it('shows an error message when the preview request fails', async () => {
    getUpdatesMock.mockRejectedValue(new Error('network'))

    renderActivityPanel()

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('加载失败，请稍后重试')
    })
  })
})
