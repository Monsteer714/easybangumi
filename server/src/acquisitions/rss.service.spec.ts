import type { RssFeed } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import type { CatalogImportService } from '../catalog/catalog-import.service'
import type { JobsPort } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import { RssService, type FeedItem } from './rss.service'

const feed = { id: 'feed-1' } as RssFeed
const item: FeedItem = {
  title: 'Release title',
  enclosureUrl: 'https://mikanani.me/Download/20261228/a.torrent',
  guid: 'release-guid',
  pubDate: null,
}

describe('RssService duplicate-bound review guard', () => {
  it('keeps a duplicate-bound NEEDS_REVIEW item in review across syncs', async () => {
    const prisma = {
      rssItem: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'item-1',
          feedId: 'feed-1',
          state: 'NEEDS_REVIEW',
          error: 'Duplicate torrent already bound to task existing-task (Existing release)',
        }),
        update: vi.fn(),
      },
    }
    const service = new RssService(
      prisma as unknown as PrismaService,
      {} as unknown as JobsPort,
      {} as unknown as CatalogImportService,
    )

    const outcome = await (
      service as unknown as {
        processFeedItem(feed: RssFeed, item: FeedItem): Promise<string>
      }
    ).processFeedItem(feed, item)

    expect(outcome).toBe('review')
    expect(prisma.rssItem.update).not.toHaveBeenCalled()
  })
})
