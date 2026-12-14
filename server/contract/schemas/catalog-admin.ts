import { z } from 'zod'
import type {
  CatalogImportResult,
  CatalogSearchResult,
} from '../../src/catalog/catalog-import.service'
import { AnimeStatusSchema, responseSchema } from './common'

export const BangumiSearchQuerySchema = z.object({
  q: z.string(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
})

export const BangumiSearchItemSchema = responseSchema<CatalogSearchResult>()(
  z.object({
    bangumiId: z.number().int(),
    name: z.string(),
    nameCn: z.string().nullable(),
    year: z.number().int().nullable(),
    episodes: z.number().int().nullable(),
    image: z.string().nullable(),
    rating: z.number().nullable(),
    imported: z.boolean(),
    animeId: z.string().nullable(),
    slug: z.string().nullable(),
  }),
)

export const BangumiSearchResultSchema = z.object({
  items: z.array(BangumiSearchItemSchema),
})

export const BangumiImportInputSchema = z.object({
  bangumiId: z.number().int().positive(),
})

export const CatalogImportResultSchema = responseSchema<CatalogImportResult>()(
  z.object({
    created: z.boolean(),
    anime: z.object({
      id: z.string(),
      slug: z.string(),
      titleCn: z.string(),
      titleJa: z.string(),
      year: z.number().int().nullable(),
      status: AnimeStatusSchema,
      totalEpisodes: z.number().int().nullable(),
      coverPath: z.string().nullable(),
    }),
    episodeCount: z.number().int(),
    coverDownloaded: z.boolean(),
  }),
)

export const catalogAdminSchemas = {
  BangumiSearchQuery: BangumiSearchQuerySchema,
  BangumiSearchItem: BangumiSearchItemSchema,
  BangumiSearchResult: BangumiSearchResultSchema,
  BangumiImportInput: BangumiImportInputSchema,
  CatalogImportResult: CatalogImportResultSchema,
} as const
