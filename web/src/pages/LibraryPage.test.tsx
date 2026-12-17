import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LibraryPage } from './LibraryPage'
import { makeAnime, makeLocalEntry, makeProgress } from '../test/factories'
import type { LibraryEntry, ProgressEntry } from '../types'
import { todayWeekday } from '../lib/format'

const library = vi.hoisted(() => ({
  entries: [] as LibraryEntry[],
  progress: new Map<string, ProgressEntry>(),
  followed: false,
}))

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    entries: library.entries,
    entriesSource: 'server' as const,
    latestProgress: (slug: string) => library.progress.get(slug),
    entryFor: (slug: string) => library.entries.find((entry) => entry.slug === slug),
    isFollowed: () => library.followed,
    toggleFollow: vi.fn(),
  }),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({ items: catalog.items }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

function renderLibrary() {
  return render(
    <MemoryRouter>
      <LibraryPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  library.entries = []
  library.progress = new Map()
  library.followed = false
  catalog.items = []
})

describe('LibraryPage', () => {
  it('shows the empty copy for each tab', async () => {
    renderLibrary()

    expect(screen.getByText('还没有在追的番')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /想看/ }))
    expect(screen.getByText('想看清单空空的')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /已看完/ }))
    expect(screen.getByText('还没有看完的番')).toBeInTheDocument()
  })

  it('links today’s followed shows to the watch page with saved progress', () => {
    catalog.items = [
      makeAnime({ slug: 'today-show', title: '今日更新番', weekday: todayWeekday() }),
    ]
    library.entries = [makeLocalEntry({ slug: 'today-show', status: 'watching' })]
    library.progress = new Map([['today-show', makeProgress({ slug: 'today-show', episode: 4 })]])

    renderLibrary()

    const link = document.querySelector<HTMLAnchorElement>('.calendar-item')
    expect(link).toHaveAttribute('href', '/watch/today-show/4')
    expect(link).toHaveTextContent('今日更新番')
    expect(link).toHaveTextContent(/看到\s*第 4 话/)
  })

  it('counts entries per tab and filters the grid', async () => {
    catalog.items = [
      makeAnime({ slug: 'a', title: 'A 番', weekday: null }),
      makeAnime({ slug: 'b', title: 'B 番', weekday: null }),
      makeAnime({ slug: 'c', title: 'C 番', weekday: null }),
    ]
    library.entries = [
      makeLocalEntry({ slug: 'a', status: 'watching' }),
      makeLocalEntry({ slug: 'b', status: 'watching' }),
      makeLocalEntry({ slug: 'c', status: 'wish' }),
    ]

    renderLibrary()

    expect(screen.getByRole('button', { name: /追番中/ }).textContent).toContain('2')
    expect(screen.getByRole('button', { name: /想看/ }).textContent).toContain('1')
    expect(screen.getByText('A 番')).toBeInTheDocument()
    expect(screen.getByText('B 番')).toBeInTheDocument()
    expect(screen.queryByText('C 番')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /想看/ }))

    expect(screen.getByText('C 番')).toBeInTheDocument()
    expect(screen.queryByText('A 番')).not.toBeInTheDocument()
  })

  it('sorts entries by the latest progress update', () => {
    catalog.items = [
      makeAnime({ slug: 'a', title: 'A 番', weekday: null }),
      makeAnime({ slug: 'b', title: 'B 番', weekday: null }),
    ]
    library.entries = [
      makeLocalEntry({ slug: 'a', status: 'watching', addedAt: 1000 }),
      makeLocalEntry({ slug: 'b', status: 'watching', addedAt: 2000 }),
    ]
    library.progress = new Map([
      ['a', makeProgress({ slug: 'a', updatedAt: 5000 })],
      ['b', makeProgress({ slug: 'b', updatedAt: 1000 })],
    ])

    renderLibrary()

    const cards = [...document.querySelectorAll('.anime-card__title')].map(
      (element) => element.textContent,
    )
    expect(cards).toEqual(['A 番', 'B 番'])
  })
})
