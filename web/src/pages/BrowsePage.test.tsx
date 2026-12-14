import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowsePage } from './BrowsePage'
import { makeAnime } from '../test/factories'
import type { CatalogSource } from '../context/CatalogContext'

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
  source: 'api' as CatalogSource,
  isLoading: false,
}))

const library = vi.hoisted(() => ({
  stats: { watching: 2, wish: 1, done: 3, episodes: 10, hours: 4 },
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => catalog,
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    stats: library.stats,
    entryFor: () => undefined,
    isFollowed: () => false,
    toggleFollow: vi.fn(),
    latestProgress: () => undefined,
  }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderBrowse(path = '/browse') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BrowsePage />
      <LocationProbe />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  catalog.items = [
    makeAnime({ slug: 'frieren', title: 'Frieren', status: 'airing', popularity: 10 }),
    makeAnime({
      slug: 'finished-show',
      title: 'Finished Show',
      titleJa: 'フィニッシュ',
      titleRomaji: 'Finished Show',
      studio: 'Studio X',
      genres: ['动作'],
      status: 'finished',
      popularity: 5,
    }),
  ]
  catalog.source = 'api'
  catalog.isLoading = false
})

describe('BrowsePage', () => {
  it('initializes search and status from the URL', () => {
    renderBrowse('/browse?q=Frieren&status=airing')

    expect(screen.getByLabelText('搜索番剧库')).toHaveValue('Frieren')
    expect(screen.getByRole('button', { name: '连载中' })).toHaveClass('is-active')
    expect(screen.getByText(/共/).textContent).toContain('1')
    expect(screen.getByText('Frieren')).toBeInTheDocument()
    expect(screen.queryByText('Finished Show')).not.toBeInTheDocument()
  })

  it('writes search text back to the URL and filters the grid', async () => {
    renderBrowse()

    await userEvent.type(screen.getByLabelText('搜索番剧库'), 'Frieren')

    expect(screen.getByTestId('location')).toHaveTextContent('/browse?q=Frieren')
    expect(screen.getByText('Frieren')).toBeInTheDocument()
    expect(screen.queryByText('Finished Show')).not.toBeInTheDocument()
  })

  it('filters by status and keeps the URL in sync', async () => {
    renderBrowse()

    await userEvent.click(screen.getByRole('button', { name: '已完结' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/browse?status=finished')
    expect(screen.queryByText('Frieren')).not.toBeInTheDocument()
    expect(screen.getByText('Finished Show')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '连载中' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/browse?status=airing')
    expect(screen.getByText('Frieren')).toBeInTheDocument()
    expect(screen.queryByText('Finished Show')).not.toBeInTheDocument()
  })

  it('clears all filters from the empty state', async () => {
    renderBrowse('/browse?q=zzz&status=finished')

    expect(screen.getByText('没有找到匹配的番剧')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '清除全部筛选' }))

    expect(screen.getByTestId('location')).toHaveTextContent('/browse')
    expect(screen.getByText('Frieren')).toBeInTheDocument()
    expect(screen.getByText('Finished Show')).toBeInTheDocument()
  })
})
