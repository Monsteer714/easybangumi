import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityPage } from './ActivityPage'
import { getAnimeUpdates } from '../api/catalog'
import { demoAnimeUpdates } from '../data/demoUpdates'
import type { AnimeUpdateView } from '../lib/activity'

vi.mock('../lib/runtime', () => ({ DEMO_MODE: true }))
vi.mock('../api/catalog', () => ({ getAnimeUpdates: vi.fn() }))
vi.mock('../data/demoUpdates', () => ({ demoAnimeUpdates: vi.fn() }))

const getUpdatesMock = vi.mocked(getAnimeUpdates)
const demoUpdatesMock = vi.mocked(demoAnimeUpdates)

function demoItem(index: number): AnimeUpdateView {
  return {
    key: `anime-${index}:2027-01-01`,
    animeId: `anime-${index}`,
    slug: `anime-${index}`,
    title: `演示番剧 ${index}`,
    titleJa: `デモ ${index}`,
    cover: `/covers/${index}.jpg`,
    banner: `/banners/${index}.jpg`,
    episodeNumber: index + 1,
    episodeTitle: null,
    day: '2027-01-01',
    readyAt: 1_800_000_000_000 - index * 1000,
  }
}

beforeEach(() => {
  getUpdatesMock.mockReset()
  demoUpdatesMock.mockReset()
})

describe('ActivityPage demo mode', () => {
  it('renders demo updates and paginates locally without calling the API', () => {
    demoUpdatesMock.mockReturnValue(Array.from({ length: 25 }, (_, index) => demoItem(index)))

    render(
      <MemoryRouter>
        <ActivityPage />
      </MemoryRouter>,
    )

    expect(getUpdatesMock).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.activity-card')).toHaveLength(20)
    const loadMore = screen.getByRole('button', { name: '加载更多' })
    fireEvent.click(loadMore)

    expect(document.querySelectorAll('.activity-card')).toHaveLength(25)
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
    expect(getUpdatesMock).not.toHaveBeenCalled()
  })
})
