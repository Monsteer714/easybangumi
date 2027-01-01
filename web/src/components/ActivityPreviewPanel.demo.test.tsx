import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityPreviewPanel } from './ActivityPreviewPanel'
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
    readyAt: Date.now(),
  }
}

beforeEach(() => {
  getUpdatesMock.mockReset()
  demoUpdatesMock.mockReset()
})

describe('ActivityPreviewPanel demo mode', () => {
  it('renders the first six demo updates without calling the API', () => {
    demoUpdatesMock.mockReturnValue(Array.from({ length: 8 }, (_, index) => demoItem(index)))

    render(
      <MemoryRouter>
        <ActivityPreviewPanel />
      </MemoryRouter>,
    )

    expect(getUpdatesMock).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.bh-panel__row')).toHaveLength(6)
    expect(screen.getByRole('link', { name: /演示番剧 0/ })).toHaveAttribute(
      'href',
      '/watch/anime-0/1',
    )
    expect(screen.queryByText('加载中…')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看全部动态' })).toHaveAttribute('href', '/activity')
  })
})
