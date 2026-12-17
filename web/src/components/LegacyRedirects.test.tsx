import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnimeRedirect, BrowseRedirect } from './LegacyRedirects'
import { makeProgress } from '../test/factories'

const library = vi.hoisted(() => ({
  progress: new Map<string, ReturnType<typeof makeProgress>>(),
  ready: true,
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    latestProgress: (slug: string) => library.progress.get(slug),
    libraryReady: library.ready,
  }),
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderRedirect(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/browse" element={<BrowseRedirect />} />
        <Route path="/anime/:slug" element={<AnimeRedirect />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  library.progress = new Map()
  library.ready = true
})

describe('legacy redirects', () => {
  it('moves /browse to /index and keeps the query string', () => {
    renderRedirect('/browse?q=Frieren&status=airing&year=2023&season=7&page=2')

    expect(screen.getByTestId('location')).toHaveTextContent(
      '/index?q=Frieren&status=airing&year=2023&season=7&page=2',
    )
  })

  it('moves /anime/:slug to the watch page and resumes saved progress', () => {
    library.progress = new Map([['frieren', makeProgress({ slug: 'frieren', episode: 5 })]])

    renderRedirect('/anime/frieren')

    expect(screen.getByTestId('location')).toHaveTextContent('/watch/frieren/5')
  })

  it('starts at episode 1 for an unwatched /anime/:slug link', () => {
    renderRedirect('/anime/new-show')

    expect(screen.getByTestId('location')).toHaveTextContent('/watch/new-show/1')
  })

  it('waits for auth/library loading before resuming saved progress', () => {
    library.ready = false
    library.progress = new Map([['frieren', makeProgress({ slug: 'frieren', episode: 5 })]])

    const view = renderRedirect('/anime/frieren')

    expect(screen.getByRole('status')).toHaveTextContent('正在打开播放页…')
    expect(screen.queryByTestId('location')).not.toBeInTheDocument()

    library.ready = true
    view.rerender(
      <MemoryRouter initialEntries={['/anime/frieren']}>
        <Routes>
          <Route path="/browse" element={<BrowseRedirect />} />
          <Route path="/anime/:slug" element={<AnimeRedirect />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('location')).toHaveTextContent('/watch/frieren/5')
  })
})
