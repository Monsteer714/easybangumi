import { AnimeStatus } from '@prisma/client'
import { z } from 'zod'

/**
 * Empty query values are treated as absent. Browsers commonly submit
 * `?status=` when a filter is cleared, which should not fail validation.
 */
function emptyToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value
}

const optionalQueryString = (maxLength: number) =>
  z.preprocess(emptyToUndefined, z.string().trim().max(maxLength).optional())

const statusQuery = z.preprocess(
  emptyToUndefined,
  z.string().trim().toUpperCase().pipe(z.nativeEnum(AnimeStatus)).optional(),
)

const sortQuery = z.preprocess(
  emptyToUndefined,
  z.enum(['rating', 'popularity', 'date', 'title']).default('popularity'),
)

const pageQuery = z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(1))

const pageSizeQuery = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(48).default(24),
)

export const CatalogListQuerySchema = z.object({
  q: optionalQueryString(100),
  genre: optionalQueryString(50),
  status: statusQuery,
  sort: sortQuery,
  page: pageQuery,
  pageSize: pageSizeQuery,
})

export type CatalogListQuery = z.infer<typeof CatalogListQuerySchema>

export const CatalogSearchQuerySchema = z.object({
  keyword: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(20).default(10),
})

export type CatalogSearchQuery = z.infer<typeof CatalogSearchQuerySchema>

export const CatalogSlugSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9-]*$/i, 'Invalid slug'),
})

export type CatalogSlugParams = z.infer<typeof CatalogSlugSchema>

export const CatalogUpdatesQuerySchema = z.object({
  cursor: z.preprocess(
    (value) => (typeof value === 'string' && value.length > 0 ? value : undefined),
    z.string().max(512).optional(),
  ),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(50).default(20)),
})

export type CatalogUpdatesQuery = z.infer<typeof CatalogUpdatesQuerySchema>
