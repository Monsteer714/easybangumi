import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HomePage } from './HomePage'
import { makeAnime, makeLocalEntry, makeProgress } from '../test/factories'

interface LibraryState {
  entries: ReturnType<typeof makeLocalEntry>[]
  progress: Map<string, ReturnType<typeof makeProgress>>
  followed: boolean
}

const library = vi.hoisted<LibraryState>(() => ({
  entries: [],
  progress: new Map(),
  followed: false,
}))

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    entries: library.entries,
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

function renderHome() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  library.entries = []
  library.progress = new Map()
  library.followed = false
  catalog.items = []
})

describe('HomePage', () => {
  it('filters and sorts continue-watching cards', () => {
    catalog.items = [
      makeAnime({ slug: 'a', title: 'A 番' }),
      makeAnime({ slug: 'b', title: 'B 番' }),
      makeAnime({ slug: 'c', title: 'C 番' }),
      makeAnime({ slug: 'd', title: 'D 番' }),
    ]
    library.entries = [
      makeLocalEntry({ slug: 'a', status: 'watching' }),
      makeLocalEntry({ slug: 'b', status: 'watching' }),
      makeLocalEntry({ slug: 'c', status: 'wish' }),
      makeLocalEntry({ slug: 'd', status: 'watching' }),
    ]
    library.progress = new Map([
      ['a', makeProgress({ slug: 'a', episode: 1, seconds: 120, updatedAt: 1000 })],
      ['b', makeProgress({ slug: 'b', episode: 2, seconds: 1400, updatedAt: 5000 })],
      ['c', makeProgress({ slug: 'c', episode: 3, seconds: 120, updatedAt: 6000 })],
      ['d', makeProgress({ slug: 'd', episode: 4, seconds: 240, updatedAt: 4000 })],
    ])

    renderHome()

    const kickers = screen
      .getAllByText(/继续观看 · EP\./)
      .map((element) => element.textContent)
    expect(kickers).toEqual(['继续观看 · EP.04', '继续观看 · EP.01'])
    expect(screen.queryByText('继续观看 · EP.02')).not.toBeInTheDocument()
    expect(screen.queryByText('继续观看 · EP.03')).not.toBeInTheDocument()
  })

  it('shows the no-update copy when the catalog is empty', () => {
    renderHome()

    expect(screen.getByText('继续观看')).toBeInTheDocument()
    expect(screen.getByText(/没有更新/)).toBeInTheDocument()
    expect(screen.queryAllByText(/继续观看 · EP\./)).toHaveLength(0)
  })
})
