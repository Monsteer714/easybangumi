import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IndexPage } from './IndexPage'
import { makeAnime, makeProgress } from '../test/factories'
import type { CatalogSource } from '../context/CatalogContext'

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
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('IndexPage', () => {
  it('sorts by rating descending and links cards to the watch page', () => {
    library.progress = new Map([
      ['high', makeProgress({ slug: 'high', episode: 4 })],
      ['mid', makeProgress({ slug: 'mid', episode: 2 })],
    ])

    renderIndex()

    expect(screen.getByText('排序：评分从高到低')).toBeInTheDocument()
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

  it('filters by years present in the catalog and by quarter month', async () => {
    renderIndex()

    const yearGroup = screen.getByRole('group', { name: '年份' })
    expect(
      within(yearGroup)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['全部', '2026', '2025', '2024'])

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

    catalog.source = 'api'
    renderIndex()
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
