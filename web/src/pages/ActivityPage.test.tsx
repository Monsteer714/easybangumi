import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityPage } from './ActivityPage'
import { getAnimeUpdates } from '../api/catalog'
import type { ApiAnimeUpdateItem, ApiAnimeUpdatesPage } from '../api/types'

vi.mock('../api/catalog', () => ({
  getAnimeUpdates: vi.fn(),
}))

const getUpdatesMock = vi.mocked(getAnimeUpdates)

function apiUpdate(overrides: Partial<ApiAnimeUpdateItem> = {}): ApiAnimeUpdateItem {
  return {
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
      title: '新的冒险',
      titleJa: null,
      durationSec: 1440,
    },
    day: '2027-01-01',
    readyAt: '2026-12-31T16:30:00.000Z',
    ...overrides,
  }
}

function renderActivity() {
  return render(
    <MemoryRouter>
      <ActivityPage />
    </MemoryRouter>,
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  getUpdatesMock.mockReset()
})

describe('ActivityPage', () => {
  it('renders grouped anime update cards from the public API', async () => {
    getUpdatesMock.mockResolvedValueOnce({ items: [apiUpdate()], nextCursor: null })

    renderActivity()

    expect(screen.getByText('加载中…')).toBeInTheDocument()
    const link = await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    expect(link).toHaveAttribute('href', '/watch/frieren/4')
    expect(link).toHaveTextContent('更新至 第 4 话 · 新的冒险')
    expect(link.querySelector('.activity-card__media img')).toHaveAttribute(
      'src',
      '/banners/frieren.jpg',
    )
    expect(screen.getAllByText('2027年1月1日 · 更新了')).toHaveLength(1)
    expect(screen.getAllByText('葬送的芙莉莲')).toHaveLength(2)
    expect(getUpdatesMock).toHaveBeenCalledWith({ limit: 20 }, { signal: expect.any(AbortSignal) })
  })

  it('falls back to the cover when no banner exists and appends the next cursor page', async () => {
    const first: ApiAnimeUpdatesPage = { items: [apiUpdate()], nextCursor: 'cursor-1' }
    const second: ApiAnimeUpdatesPage = {
      items: [
        apiUpdate({
          anime: {
            ...apiUpdate().anime,
            id: 'anime-2',
            slug: 'other',
            titleCn: '另一部番',
            bannerCoverPath: null,
            coverPath: '/covers/other.jpg',
          },
          episode: { ...apiUpdate().episode, id: 'ep-2', animeId: 'anime-2', number: 2 },
          day: '2026-12-31',
          readyAt: '2026-12-30T16:30:00.000Z',
        }),
      ],
      nextCursor: null,
    }
    getUpdatesMock.mockResolvedValueOnce(first).mockResolvedValueOnce(second)

    renderActivity()

    await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    const other = await screen.findByRole('link', { name: /另一部番/ })
    expect(other).toHaveAttribute('href', '/watch/other/2')
    expect(other.querySelector('.activity-card__media img')).toHaveAttribute(
      'src',
      '/covers/other.jpg',
    )
    expect(screen.getByText('2026年12月31日 · 更新了')).toBeInTheDocument()
    expect(getUpdatesMock).toHaveBeenLastCalledWith({ cursor: 'cursor-1', limit: 20 })
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
  })

  it('shows the empty state when there are no updates', async () => {
    getUpdatesMock.mockResolvedValueOnce({ items: [], nextCursor: null })

    renderActivity()

    expect(await screen.findByRole('heading', { name: '暂无更新' })).toBeInTheDocument()
  })

  it('shows an error state and retries', async () => {
    getUpdatesMock
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ items: [apiUpdate()], nextCursor: null })

    renderActivity()

    expect(await screen.findByText('动态加载失败，请稍后重试。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('link', { name: /葬送的芙莉莲/ })).toBeInTheDocument()
    expect(getUpdatesMock).toHaveBeenCalledTimes(2)
  })

  it('renders placeholder artwork and omits the episode title when absent', async () => {
    getUpdatesMock.mockResolvedValueOnce({
      items: [
        apiUpdate({
          anime: {
            ...apiUpdate().anime,
            titleCn: '无图番剧',
            coverPath: null,
            bannerCoverPath: null,
          },
          episode: { ...apiUpdate().episode, title: null },
        }),
      ],
      nextCursor: null,
    })

    renderActivity()

    const link = await screen.findByRole('link', { name: /无图番剧/ })
    expect(link.querySelector('img')).not.toBeInTheDocument()
    expect(link).toHaveTextContent('更新至 第 4 话')
    expect(link).not.toHaveTextContent('·')
    expect(link.querySelector('.activity-card__placeholder')).toHaveTextContent('无')
    expect(document.querySelector('.activity-card__avatar')).toHaveTextContent('无')
  })

  it('shows a loading-more failure and retries with the same cursor', async () => {
    const first: ApiAnimeUpdatesPage = { items: [apiUpdate()], nextCursor: 'cursor-1' }
    const second: ApiAnimeUpdatesPage = {
      items: [
        apiUpdate({
          anime: {
            ...apiUpdate().anime,
            id: 'anime-2',
            slug: 'other',
            titleCn: '另一部番',
          },
          episode: { ...apiUpdate().episode, id: 'ep-2', animeId: 'anime-2', number: 2 },
        }),
      ],
      nextCursor: null,
    }
    getUpdatesMock
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(second)

    renderActivity()

    await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    expect(await screen.findByText('加载更多失败，请重试。')).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: '重试加载更多' })
    expect(retry).toBeEnabled()
    fireEvent.click(retry)

    expect(await screen.findByRole('link', { name: /另一部番/ })).toBeInTheDocument()
    expect(screen.queryByText('加载更多失败，请重试。')).not.toBeInTheDocument()
    expect(getUpdatesMock).toHaveBeenCalledTimes(3)
    expect(getUpdatesMock).toHaveBeenLastCalledWith({ cursor: 'cursor-1', limit: 20 })
  })

  it('disables load-more while pending and appends the next page', async () => {
    const first: ApiAnimeUpdatesPage = { items: [apiUpdate()], nextCursor: 'cursor-1' }
    const pending = deferred<ApiAnimeUpdatesPage>()
    getUpdatesMock.mockResolvedValueOnce(first).mockReturnValueOnce(pending.promise)

    renderActivity()

    await screen.findByRole('link', { name: /葬送的芙莉莲/ })
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    const loadingButton = screen.getByRole('button', { name: '加载中…' })
    expect(loadingButton).toBeDisabled()
    fireEvent.click(loadingButton)
    expect(getUpdatesMock).toHaveBeenCalledTimes(2)

    await act(async () => {
      pending.resolve({
        items: [
          apiUpdate({
            anime: { ...apiUpdate().anime, id: 'anime-2', slug: 'other', titleCn: '另一部番' },
            episode: { ...apiUpdate().episode, id: 'ep-2', animeId: 'anime-2', number: 2 },
          }),
        ],
        nextCursor: null,
      })
      await pending.promise
    })

    expect(await screen.findByRole('link', { name: /另一部番/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /加载/ })).not.toBeInTheDocument()
  })

  it('skips the request when unmounted before the effect microtask runs', async () => {
    getUpdatesMock.mockResolvedValue({ items: [], nextCursor: null })
    const view = renderActivity()
    view.unmount()
    await Promise.resolve()

    expect(getUpdatesMock).not.toHaveBeenCalled()
  })

  it('ignores responses that settle after unmount', async () => {
    const resolved = deferred<ApiAnimeUpdatesPage>()
    getUpdatesMock.mockReturnValueOnce(resolved.promise)
    const first = renderActivity()
    await Promise.resolve()
    expect(getUpdatesMock).toHaveBeenCalledTimes(1)
    first.unmount()
    await act(async () => {
      resolved.resolve({ items: [apiUpdate()], nextCursor: null })
      await resolved.promise
    })

    const rejected = deferred<ApiAnimeUpdatesPage>()
    getUpdatesMock.mockReturnValueOnce(rejected.promise)
    const second = renderActivity()
    await Promise.resolve()
    second.unmount()
    await act(async () => {
      rejected.reject(new Error('network'))
      await rejected.promise.catch(() => undefined)
    })
  })
})
