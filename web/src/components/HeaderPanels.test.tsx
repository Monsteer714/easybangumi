import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityPreviewPanel } from './ActivityPreviewPanel'
import { HeaderHoverPanel, HeaderHoverPanelGroup } from './HeaderHoverPanel'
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

function renderHeaderPanels() {
  return render(
    <MemoryRouter>
      <HeaderHoverPanelGroup>
        <HeaderHoverPanel to="/activity" label="动态" icon={<span>activity</span>}>
          <p>动态内容</p>
        </HeaderHoverPanel>
        <HeaderHoverPanel to="/history" label="历史" icon={<span>history</span>}>
          <p>历史内容</p>
        </HeaderHoverPanel>
      </HeaderHoverPanelGroup>
    </MemoryRouter>,
  )
}

function panelFor(label: string): Element | null {
  return (
    [...document.querySelectorAll('.bh-panel')].find(
      (panel) => panel.getAttribute('aria-label') === `${label}预览`,
    ) ?? null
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
  auth.status = 'anonymous'
  library.progress = []
  catalog.items = []
  getHistoryMock.mockReset()
  getUpdatesMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('HeaderHoverPanel', () => {
  it('fades out after the leave grace and unmounts only after the fade finishes', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '动态' })
    expect(link).toHaveAttribute('href', '/activity')
    expect(link).toHaveAttribute('aria-expanded', 'false')
    expect(panelFor('动态')).toBeNull()

    const wrap = link.parentElement!
    fireEvent.mouseEnter(wrap)
    expect(link).toHaveAttribute('aria-expanded', 'true')
    expect(panelFor('动态')).toHaveTextContent('动态内容')
    expect(panelFor('动态')).not.toHaveClass('is-closing')

    fireEvent.mouseLeave(wrap)
    act(() => vi.advanceTimersByTime(119))
    expect(panelFor('动态')).not.toHaveClass('is-closing')

    act(() => vi.advanceTimersByTime(1))
    expect(link).toHaveAttribute('aria-expanded', 'false')
    expect(panelFor('动态')).toHaveClass('is-closing')
    expect(panelFor('动态')).toHaveAttribute('aria-hidden', 'true')

    // Re-entering during the fade cancels the close and fades back in.
    fireEvent.mouseEnter(wrap)
    expect(link).toHaveAttribute('aria-expanded', 'true')
    expect(panelFor('动态')).not.toHaveClass('is-closing')

    fireEvent.mouseLeave(wrap)
    act(() => vi.advanceTimersByTime(120))
    expect(panelFor('动态')).toHaveClass('is-closing')
    act(() => vi.advanceTimersByTime(159))
    expect(panelFor('动态')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(panelFor('动态')).toBeNull()
  })

  it('opens on keyboard focus and fades out on Escape', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '历史' })
    expect(link).toHaveAttribute('href', '/history')

    fireEvent.focus(link)
    expect(panelFor('历史')).toHaveTextContent('历史内容')

    fireEvent.keyDown(link.parentElement!, { key: 'Escape' })
    expect(link).toHaveAttribute('aria-expanded', 'false')
    expect(panelFor('历史')).toHaveClass('is-closing')
    act(() => vi.advanceTimersByTime(160))
    expect(panelFor('历史')).toBeNull()
  })

  it('waits for the other panel to finish fading out before opening, in both directions', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const activityLink = screen.getByRole('link', { name: '动态' })
    const historyLink = screen.getByRole('link', { name: '历史' })
    const activityWrap = activityLink.parentElement!
    const historyWrap = historyLink.parentElement!

    fireEvent.mouseEnter(activityWrap)
    expect(panelFor('动态')).not.toBeNull()

    fireEvent.mouseEnter(historyWrap)
    expect(panelFor('动态')).toHaveClass('is-closing')
    expect(panelFor('历史')).toBeNull()
    expect(historyLink).toHaveAttribute('aria-expanded', 'false')

    act(() => vi.advanceTimersByTime(100))
    expect(panelFor('历史')).toBeNull()
    act(() => vi.advanceTimersByTime(60))
    expect(panelFor('动态')).toBeNull()
    expect(panelFor('历史')).not.toBeNull()
    expect(panelFor('历史')).not.toHaveClass('is-closing')
    expect(historyLink).toHaveAttribute('aria-expanded', 'true')

    fireEvent.mouseEnter(activityWrap)
    expect(panelFor('历史')).toHaveClass('is-closing')
    expect(panelFor('动态')).toBeNull()
    act(() => vi.advanceTimersByTime(160))
    expect(panelFor('历史')).toBeNull()
    expect(panelFor('动态')).not.toBeNull()
    expect(activityLink).toHaveAttribute('aria-expanded', 'true')
  })

  it('cancels a pending panel when the pointer returns or leaves the waiting tool', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const activityWrap = screen.getByRole('link', { name: '动态' }).parentElement!
    const historyWrap = screen.getByRole('link', { name: '历史' }).parentElement!

    fireEvent.mouseEnter(activityWrap)
    fireEvent.mouseEnter(historyWrap)
    fireEvent.mouseEnter(activityWrap)

    act(() => vi.advanceTimersByTime(300))
    expect(panelFor('动态')).not.toBeNull()
    expect(panelFor('动态')).not.toHaveClass('is-closing')
    expect(panelFor('历史')).toBeNull()

    fireEvent.mouseEnter(historyWrap)
    fireEvent.mouseLeave(historyWrap)
    act(() => vi.advanceTimersByTime(300))
    expect(panelFor('动态')).toBeNull()
    expect(panelFor('历史')).toBeNull()
  })

  it('switches instantly without fade timing when reduced motion is preferred', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === '(prefers-reduced-motion: reduce)',
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    )
    renderHeaderPanels()

    const activityWrap = screen.getByRole('link', { name: '动态' }).parentElement!
    const historyWrap = screen.getByRole('link', { name: '历史' }).parentElement!

    fireEvent.mouseEnter(activityWrap)
    expect(panelFor('动态')).not.toBeNull()

    fireEvent.mouseEnter(historyWrap)
    expect(panelFor('动态')).toBeNull()
    expect(panelFor('历史')).not.toBeNull()
    expect(panelFor('历史')).not.toHaveClass('is-closing')
  })

  it('renders and keeps an open panel when matchMedia is unavailable', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue(undefined as unknown as MediaQueryList)
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '动态' })
    fireEvent.mouseEnter(link.parentElement!)
    expect(panelFor('动态')).toHaveTextContent('动态内容')

    fireEvent.focus(link)
    expect(panelFor('动态')).not.toHaveClass('is-closing')
  })

  it('tracks reduced-motion changes from the media query listener', () => {
    let listener: ((event: MediaQueryListEvent) => void) | null = null
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: (event: string, handler: EventListenerOrEventListenerObject) => {
            if (event === 'change') {
              listener = handler as unknown as (event: MediaQueryListEvent) => void
            }
          },
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    )
    renderHeaderPanels()
    expect(listener).not.toBeNull()

    const activityWrap = screen.getByRole('link', { name: '动态' }).parentElement!
    const historyWrap = screen.getByRole('link', { name: '历史' }).parentElement!
    fireEvent.mouseEnter(activityWrap)
    expect(panelFor('动态')).not.toBeNull()

    act(() => listener!({ matches: true } as MediaQueryListEvent))
    fireEvent.mouseEnter(historyWrap)

    expect(panelFor('动态')).toBeNull()
    expect(panelFor('历史')).not.toBeNull()
  })

  it('clears the pending leave grace timer when the pointer returns in time', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '动态' })
    const wrap = link.parentElement!
    fireEvent.mouseEnter(wrap)
    fireEvent.mouseLeave(wrap)
    act(() => vi.advanceTimersByTime(60))
    fireEvent.mouseEnter(wrap)

    expect(panelFor('动态')).not.toHaveClass('is-closing')
    act(() => vi.advanceTimersByTime(200))
    expect(panelFor('动态')).not.toHaveClass('is-closing')
    expect(link).toHaveAttribute('aria-expanded', 'true')
  })

  it('closes on blur when focus leaves the tool and ignores other keys', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '动态' })
    const wrap = link.parentElement!
    fireEvent.focus(link)
    const panel = panelFor('动态')!

    fireEvent.keyDown(wrap, { key: 'Enter' })
    expect(panel).not.toHaveClass('is-closing')

    fireEvent.blur(wrap, { relatedTarget: panel })
    expect(panel).not.toHaveClass('is-closing')

    fireEvent.blur(wrap, { relatedTarget: null })
    expect(panel).toHaveClass('is-closing')
    act(() => vi.advanceTimersByTime(160))
    expect(panelFor('动态')).toBeNull()

    fireEvent.focus(link)
    const reopened = panelFor('动态')!
    fireEvent.blur(wrap, { relatedTarget: document.body })
    expect(reopened).toHaveClass('is-closing')
  })

  it('uses a local coordinator when rendered outside a panel group', () => {
    render(
      <MemoryRouter>
        <HeaderHoverPanel to="/activity" label="动态" icon={<span>activity</span>}>
          <p>独立动态</p>
        </HeaderHoverPanel>
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: '动态' })
    fireEvent.mouseEnter(link.parentElement!)
    expect(panelFor('动态')).toHaveTextContent('独立动态')
  })

  it('drops stale panel state when the route changes and reopens on the new pathname', () => {
    renderHeaderPanels()

    const link = screen.getByRole('link', { name: '动态' })
    fireEvent.mouseEnter(link.parentElement!)
    expect(panelFor('动态')).not.toBeNull()

    fireEvent.click(link)
    expect(panelFor('动态')).toBeNull()
    expect(screen.getByRole('link', { name: '动态' })).toHaveAttribute('aria-expanded', 'false')

    const nextLink = screen.getByRole('link', { name: '动态' })
    fireEvent.mouseEnter(nextLink.parentElement!)
    expect(panelFor('动态')).not.toBeNull()
    expect(nextLink).toHaveAttribute('aria-expanded', 'true')
  })

  it('handles a pending panel while another is already closing and cancels it', () => {
    vi.useFakeTimers()
    renderHeaderPanels()

    const activityWrap = screen.getByRole('link', { name: '动态' }).parentElement!
    const historyWrap = screen.getByRole('link', { name: '历史' }).parentElement!
    fireEvent.mouseEnter(activityWrap)
    fireEvent.mouseEnter(historyWrap)
    fireEvent.mouseEnter(historyWrap)
    fireEvent.keyDown(historyWrap, { key: 'Escape' })

    act(() => vi.advanceTimersByTime(160))
    expect(panelFor('动态')).toBeNull()
    expect(panelFor('历史')).toBeNull()
  })
})

describe('HistoryPreviewPanel', () => {
  it('shows local history grouped into 今天 / 昨天 / 更早 with one row per anime', () => {
    const now = Date.now()
    catalog.items = [
      makeAnime({ slug: 'frieren', title: '葬送的芙莉莲', episodes: [] }),
      makeAnime({ slug: 'other', title: '另一部番', episodes: [] }),
      makeAnime({ slug: 'third', title: '第三部', episodes: [] }),
    ]
    library.progress = [
      makeProgress({ slug: 'frieren', episode: 1, updatedAt: now - 120_000 }),
      makeProgress({ slug: 'frieren', episode: 2, updatedAt: now - 60_000 }),
      makeProgress({ slug: 'other', episode: 4, updatedAt: now - 86_400_000 }),
      makeProgress({ slug: 'third', episode: 3, updatedAt: now - 5 * 86_400_000 }),
    ]

    renderPanel()

    expect(screen.getByText('今天')).toBeInTheDocument()
    expect(screen.getByText('昨天')).toBeInTheDocument()
    expect(screen.getByText('更早')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /葬送的芙莉莲/ })).toHaveLength(1)
    expect(screen.getByRole('link', { name: /葬送的芙莉莲/ })).toHaveAttribute(
      'href',
      '/watch/frieren/2',
    )
    expect(screen.getByRole('link', { name: /另一部番/ })).toHaveAttribute('href', '/watch/other/4')
    expect(screen.getByRole('link', { name: '查看全部历史' })).toHaveAttribute('href', '/history')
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
    expect(screen.getByRole('link', { name: '查看全部历史' })).toHaveAttribute('href', '/history')
    expect(getHistoryMock).toHaveBeenCalledWith({ limit: 6 }, expect.any(AbortSignal))
  })

  it('shows an error message when the preview request fails', async () => {
    auth.status = 'authenticated'
    getHistoryMock.mockRejectedValue(new Error('network'))

    renderPanel()

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('加载失败，请稍后重试')
    })
    expect(screen.getByRole('link', { name: '查看全部历史' })).toHaveAttribute('href', '/history')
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

  it('renders a fallback thumbnail when the update has no artwork', async () => {
    getUpdatesMock.mockResolvedValue({
      items: [
        {
          ...updateItem(),
          anime: {
            ...updateItem().anime,
            titleCn: '无图番剧',
            coverPath: null,
            bannerCoverPath: null,
          },
        },
      ],
      nextCursor: null,
    })

    renderActivityPanel()

    const row = await screen.findByRole('link', { name: /无图番剧/ })
    expect(row.querySelector('img')).not.toBeInTheDocument()
    expect(row.querySelector('.bh-panel__thumb--fallback')).toHaveTextContent('无')
  })

  it('skips loading when unmounted before the microtask and ignores settled requests', async () => {
    getUpdatesMock.mockResolvedValueOnce({ items: [], nextCursor: null })
    const beforeMicrotask = renderActivityPanel()
    beforeMicrotask.unmount()
    await Promise.resolve()
    expect(getUpdatesMock).not.toHaveBeenCalled()

    getUpdatesMock.mockReset()
    const resolved = deferred<{ items: ApiAnimeUpdateItem[]; nextCursor: string | null }>()
    getUpdatesMock.mockReturnValueOnce(resolved.promise)
    const resolving = renderActivityPanel()
    expect(screen.getByText('加载中…')).toBeInTheDocument()
    await Promise.resolve()
    resolving.unmount()
    await act(async () => {
      resolved.resolve({ items: [updateItem()], nextCursor: null })
      await resolved.promise
    })

    getUpdatesMock.mockReset()
    const rejected = deferred<{ items: ApiAnimeUpdateItem[]; nextCursor: string | null }>()
    getUpdatesMock.mockReturnValueOnce(rejected.promise)
    const rejecting = renderActivityPanel()
    await Promise.resolve()
    rejecting.unmount()
    await act(async () => {
      rejected.reject(new Error('network'))
      await rejected.promise.catch(() => undefined)
    })
  })
})
