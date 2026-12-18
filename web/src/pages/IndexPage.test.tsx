import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IndexPage } from './IndexPage'
import { makeAnime, makeProgress } from '../test/factories'
import type { CatalogSource } from '../context/CatalogContext'
import { todayWeekday } from '../lib/format'

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
  source: 'api' as CatalogSource,
  isLoading: false,
}))

const library = vi.hoisted(() => ({
  progress: new Map<string, ReturnType<typeof makeProgress>>(),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => catalog,
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    latestProgress: (slug: string) => library.progress.get(slug),
  }),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, status: 'anonymous', logout: vi.fn() }),
}))

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'dark', toggleTheme: vi.fn() }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderIndex(path = '/index') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <IndexPage />
      <LocationProbe />
    </MemoryRouter>,
  )
}

function cardTitles(): string[] {
  return [...document.querySelectorAll('.index-card__title')].map(
    (element) => element.textContent ?? '',
  )
}

function expectedYearButtons(): string[] {
  const currentYear = new Date().getFullYear()
  return [
    '全部',
    ...Array.from({ length: currentYear - 2014 + 1 }, (_, index) => String(currentYear - index)),
  ]
}

beforeEach(() => {
  catalog.items = [
    makeAnime({
      slug: 'high',
      title: '高分番',
      rating: 9.8,
      votes: 50,
      year: 2026,
      season: '春',
      status: 'airing',
    }),
    makeAnime({
      slug: 'mid',
      title: '中分番',
      rating: 8.5,
      votes: 200,
      year: 2025,
      season: '秋',
      status: 'finished',
    }),
    makeAnime({
      slug: 'low',
      title: '低分番',
      rating: 7.2,
      votes: 10,
      year: 2025,
      season: '冬',
      status: 'airing',
    }),
    makeAnime({
      slug: 'unrated',
      title: '无分番',
      rating: 0,
      votes: 0,
      year: 2024,
      season: '夏',
      status: 'finished',
    }),
  ]
  catalog.source = 'api'
  catalog.isLoading = false
  library.progress = new Map()
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('IndexPage', () => {
  it('links cards to the watch page using saved progress', () => {
    library.progress = new Map([
      ['high', makeProgress({ slug: 'high', episode: 4 })],
      ['mid', makeProgress({ slug: 'mid', episode: 2 })],
    ])

    renderIndex('/index?sort=rating')

    expect(screen.getByRole('button', { name: '最高评分' })).toHaveAttribute('aria-pressed', 'true')
    expect(cardTitles()).toEqual(['高分番', '中分番', '低分番', '无分番'])
    expect(screen.getByRole('link', { name: '播放《高分番》' })).toHaveAttribute(
      'href',
      '/watch/high/4',
    )
    expect(screen.getByRole('link', { name: '播放《中分番》' })).toHaveAttribute(
      'href',
      '/watch/mid/2',
    )
    expect(screen.getByRole('link', { name: '播放《低分番》' })).toHaveAttribute(
      'href',
      '/watch/low/1',
    )
    expect(screen.getByRole('link', { name: '播放《无分番》' })).toHaveAttribute(
      'href',
      '/watch/unrated/1',
    )
  })

  it('shows a random high-res banner, skips missing covers, avoids repeats, and keeps it while browsing', async () => {
    catalog.items = [
      makeAnime({ slug: 'no-banner', title: '无横幅' }),
      makeAnime({
        slug: 'b1',
        title: '横幅一',
        bannerCover: '/media/covers/b1-banner.jpg',
        popularity: 300,
      }),
      makeAnime({
        slug: 'b2',
        title: '横幅二',
        bannerCover: '/media/covers/b2-banner.jpg',
        popularity: 200,
      }),
    ]
    library.progress = new Map([['b1', makeProgress({ slug: 'b1', episode: 3 })]])
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)

    const view = renderIndex()

    await waitFor(() =>
      expect(document.querySelector('.index-banner__link')).toHaveAttribute(
        'aria-label',
        '播放《横幅一》',
      ),
    )
    const bannerLink = document.querySelector<HTMLAnchorElement>('.index-banner__link')
    expect(bannerLink).toHaveAttribute('href', '/watch/b1/3')
    expect(bannerLink?.querySelector('.index-banner__img')).toHaveAttribute(
      'src',
      '/media/covers/b1-banner.jpg',
    )
    expect(randomSpy).toHaveBeenCalledTimes(1)

    await userEvent.click(
      within(screen.getByRole('group', { name: '状态' })).getByRole('button', { name: '连载' }),
    )
    expect(document.querySelector('.index-banner__link')).toHaveAttribute('href', '/watch/b1/3')

    view.unmount()
    renderIndex()
    await waitFor(() =>
      expect(document.querySelector('.index-banner__link')).toHaveAttribute(
        'aria-label',
        '播放《横幅二》',
      ),
    )
    expect(document.querySelector('.index-banner__link')).toHaveAttribute('href', '/watch/b2/1')
  })

  it('uses the scroll-aware header on desktop and the solid header on mobile', () => {
    let wide = true
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(min-width: 921px)' && wide,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))

    const desktop = renderIndex()
    const desktopHeader = document.querySelector('.bh-header')
    expect(desktopHeader).toHaveClass('bh-header--scroll')
    expect(desktopHeader).not.toHaveClass('bh-header--solid')
    desktop.unmount()

    wide = false
    renderIndex()
    const mobileHeader = document.querySelector('.bh-header')
    expect(mobileHeader).toHaveClass('bh-header--solid')
    expect(mobileHeader).not.toHaveClass('bh-header--scroll')
  })

  it('turns the desktop index header opaque after scrolling past 64px', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(min-width: 921px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 })
    renderIndex()

    const header = document.querySelector('.bh-header')
    expect(header).not.toHaveClass('is-scrolled')

    act(() => {
      window.scrollY = 64
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header).not.toHaveClass('is-scrolled')

    act(() => {
      window.scrollY = 65
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header).toHaveClass('is-scrolled')

    act(() => {
      window.scrollY = 0
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header).not.toHaveClass('is-scrolled')
  })

  it('defaults to followers and toggles every sort option and direction', async () => {
    const today = todayWeekday()
    const weekdayDaysAgo = (days: number) => ((today - days - 1 + 700) % 7) + 1
    catalog.items = [
      makeAnime({
        slug: 'a',
        title: 'A 番',
        popularity: 500,
        votes: 10,
        rating: 9,
        year: 2024,
        season: '冬',
        weekday: today,
        status: 'finished',
      }),
      makeAnime({
        slug: 'b',
        title: 'B 番',
        popularity: 0,
        votes: 900,
        rating: 7,
        year: 2025,
        season: '秋',
        weekday: weekdayDaysAgo(2),
        status: 'airing',
      }),
      makeAnime({
        slug: 'c',
        title: 'C 番',
        popularity: 100,
        votes: 500,
        rating: 8,
        year: 2026,
        season: '春',
        weekday: weekdayDaysAgo(4),
        status: 'airing',
      }),
      makeAnime({
        slug: 'd',
        title: 'D 番',
        popularity: 50,
        votes: 0,
        rating: 0,
        year: null,
        season: '',
        weekday: null,
        status: 'upcoming',
      }),
    ]

    renderIndex()

    const sortGroup = screen.getByRole('group', { name: '排序' })
    expect(within(sortGroup).getByRole('button', { name: '追番人数' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(cardTitles()).toEqual(['B 番', 'A 番', 'C 番', 'D 番'])
    expect(
      document.querySelectorAll('.index-sort__item.is-active .index-sort__arrow.is-active'),
    ).toHaveLength(1)

    await userEvent.click(within(sortGroup).getByRole('button', { name: '追番人数' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=popularity&order=asc')
    expect(cardTitles()).toEqual(['D 番', 'C 番', 'A 番', 'B 番'])
    expect(document.querySelector('.index-sort__arrow--up.is-active')).not.toBeNull()

    await userEvent.click(within(sortGroup).getByRole('button', { name: '追番人数' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index')
    expect(cardTitles()).toEqual(['B 番', 'A 番', 'C 番', 'D 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '播放数量' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=plays')
    expect(cardTitles()).toEqual(['B 番', 'C 番', 'D 番', 'A 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '播放数量' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=plays&order=asc')
    expect(cardTitles()).toEqual(['A 番', 'D 番', 'C 番', 'B 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '最高评分' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=rating')
    expect(cardTitles()).toEqual(['A 番', 'C 番', 'B 番', 'D 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '最高评分' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=rating')
    expect(cardTitles()).toEqual(['A 番', 'C 番', 'B 番', 'D 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '开播时间' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=date')
    expect(cardTitles()).toEqual(['C 番', 'B 番', 'A 番', 'D 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '开播时间' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=date&order=asc')
    expect(cardTitles()).toEqual(['D 番', 'A 番', 'B 番', 'C 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '更新时间' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=updated')
    expect(cardTitles()).toEqual(['A 番', 'B 番', 'C 番', 'D 番'])

    await userEvent.click(within(sortGroup).getByRole('button', { name: '更新时间' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index?sort=updated&order=asc')
    expect(cardTitles()).toEqual(['D 番', 'C 番', 'B 番', 'A 番'])
  })

  it('sorts ties, renders upcoming/card fallbacks, and hides broken covers', () => {
    catalog.items = [
      makeAnime({ slug: 'b', title: 'B 番', rating: 8, votes: 100, rank: 5, year: 2025 }),
      makeAnime({ slug: 'a', title: 'A 番', rating: 8, votes: 100, rank: 5, year: 2025 }),
      makeAnime({ slug: 'd', title: 'D 番', rating: 8, votes: 100, rank: 2, year: null }),
      makeAnime({
        slug: 'e',
        title: 'E 番',
        rating: 8,
        votes: 100,
        rank: null,
        year: 2025,
        status: 'upcoming',
      }),
      makeAnime({ slug: 'c', title: 'C 番', rating: 8, votes: 50, rank: 1, year: 2025 }),
    ]

    const { container } = renderIndex('/index?sort=rating')

    expect(cardTitles()).toEqual(['D 番', 'A 番', 'B 番', 'E 番', 'C 番'])
    expect(screen.getByText('即将开播')).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: '年份' }))
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(expectedYearButtons())

    const image = container.querySelector<HTMLImageElement>('.index-card__poster img')
    if (!image) throw new Error('Missing card image')
    fireEvent.error(image)
    expect(image.style.visibility).toBe('hidden')
  })

  it('filters by 全部 / 连载 / 完结 and resets pagination', async () => {
    renderIndex('/index?page=2')

    const statusGroup = screen.getByRole('group', { name: '状态' })
    expect(within(statusGroup).getByRole('button', { name: '全部' })).toHaveClass('is-active')

    await userEvent.click(within(statusGroup).getByRole('button', { name: '连载' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?status=airing')
    expect(cardTitles()).toEqual(['高分番', '低分番'])

    await userEvent.click(within(statusGroup).getByRole('button', { name: '完结' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?status=finished')
    expect(cardTitles()).toEqual(['中分番', '无分番'])

    await userEvent.click(within(statusGroup).getByRole('button', { name: '全部' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index')
    expect(cardTitles()).toHaveLength(4)
  })

  it('offers every year down to 2014 and filters by year and quarter month', async () => {
    renderIndex()

    const yearGroup = screen.getByRole('group', { name: '年份' })
    const yearButtons = within(yearGroup)
      .getAllByRole('button')
      .map((button) => button.textContent)
    expect(yearButtons).toEqual(expectedYearButtons())
    expect(yearButtons).toContain('2021')
    expect(yearButtons).toContain('2020')

    await userEvent.click(within(yearGroup).getByRole('button', { name: '2025' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?year=2025')
    expect(cardTitles()).toEqual(['中分番', '低分番'])

    const seasonGroup = screen.getByRole('group', { name: '季度' })
    await userEvent.click(within(seasonGroup).getByRole('button', { name: '1月' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?year=2025&season=1')
    expect(cardTitles()).toEqual(['低分番'])

    await userEvent.click(within(yearGroup).getByRole('button', { name: '全部' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?season=1')
    expect(cardTitles()).toEqual(['低分番'])

    await userEvent.click(within(seasonGroup).getByRole('button', { name: '4月' }))
    expect(cardTitles()).toEqual(['高分番'])

    await userEvent.click(within(seasonGroup).getByRole('button', { name: '7月' }))
    expect(cardTitles()).toEqual(['无分番'])

    await userEvent.click(within(seasonGroup).getByRole('button', { name: '10月' }))
    expect(cardTitles()).toEqual(['中分番'])

    await userEvent.click(within(seasonGroup).getByRole('button', { name: '全部' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index')
    expect(cardTitles()).toHaveLength(4)
  })

  it('filters by keyword from the URL and clears only the keyword', async () => {
    renderIndex('/index?q=%E9%AB%98%E5%88%86&year=2026')

    expect(screen.getByText(/搜索「高分」/)).toBeInTheDocument()
    expect(cardTitles()).toEqual(['高分番'])

    await userEvent.click(screen.getByRole('button', { name: '清除搜索关键词' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?year=2026')
    expect(screen.getByText('高分番')).toBeInTheDocument()
  })

  it('paginates 20 items per page in rating order and scrolls to the top', async () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    catalog.items = Array.from({ length: 25 }, (_, index) =>
      makeAnime({
        slug: `anime-${index + 1}`,
        title: `番剧 ${index + 1}`,
        rating: 10 - index * 0.1,
        votes: 100 - index,
        year: 2026,
        season: '春',
        status: 'airing',
      }),
    )

    renderIndex()

    expect(cardTitles()).toHaveLength(20)
    expect(cardTitles()[0]).toBe('番剧 1')
    expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: /上一页/ })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index?page=2')
    expect(cardTitles()).toHaveLength(5)
    expect(cardTitles()[0]).toBe('番剧 21')
    expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: /下一页/ })).toBeDisabled()
    expect(scrollSpy).toHaveBeenCalledWith({ top: 0 })

    await userEvent.click(screen.getByRole('button', { name: '上一页' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/index')
    expect(cardTitles()[0]).toBe('番剧 1')

    await userEvent.click(screen.getByRole('button', { name: '2' }))
    await userEvent.click(
      within(screen.getByRole('group', { name: '状态' })).getByRole('button', { name: '完结' }),
    )
    expect(screen.getByTestId('location')).toHaveTextContent('/index?status=finished')
    expect(screen.getByText('没有找到匹配的番剧')).toBeInTheDocument()
  })

  it('renders pagination windows with both gap styles for long catalogs', () => {
    catalog.items = Array.from({ length: 161 }, (_, index) =>
      makeAnime({
        slug: `long-${index + 1}`,
        title: `长番 ${index + 1}`,
        rating: 10 - index * 0.01,
        votes: 1000 - index,
        year: 2026,
        season: '春',
        status: 'airing',
      }),
    )

    for (const page of [1, 4, 5, 9]) {
      const view = renderIndex(`/index?page=${page}`)
      const active = document.querySelector('.index-page-btn.is-active')
      expect(active).toHaveTextContent(String(page))
      expect(active).toHaveAttribute('aria-current', 'page')
      expect(document.querySelectorAll('.index-page-gap').length).toBeGreaterThan(0)
      view.unmount()
    }
  })

  it('clears all filters from the empty state', async () => {
    renderIndex('/index?q=missing&status=airing&year=2025&season=7')

    expect(screen.getByText('没有找到匹配的番剧')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '清除全部筛选' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/index')
    expect(cardTitles()).toHaveLength(4)
  })

  it('shows loading, unavailable, and empty catalog states', () => {
    catalog.items = []
    catalog.isLoading = true
    catalog.source = 'loading'
    const loadingView = renderIndex()
    expect(screen.getByRole('heading', { name: '正在加载番剧目录…' })).toBeInTheDocument()
    expect(screen.getByText('加载中')).toBeInTheDocument()
    loadingView.unmount()

    catalog.isLoading = false
    catalog.source = 'unavailable'
    const unavailableView = renderIndex()
    expect(screen.getByRole('heading', { name: '目录 API 暂不可达' })).toBeInTheDocument()
    unavailableView.unmount()

    catalog.source = 'demo'
    renderIndex()
    expect(screen.getByText('演示数据')).toBeInTheDocument()
    expect(screen.getByText('没有找到匹配的番剧')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '清除全部筛选' })).not.toBeInTheDocument()
  })

  it('expands the mobile filter panel from its toggle button', () => {
    renderIndex()

    const aside = screen.getByRole('complementary', { name: '筛选' })
    const toggle = within(aside).getByRole('button', { name: /筛选/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(aside).not.toHaveClass('is-open')

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(aside).toHaveClass('is-open')
  })
})
