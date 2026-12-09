import {
  BangumiImportInputSchema,
  BangumiSearchQuerySchema,
  BangumiSearchResultSchema,
  CatalogImportResultSchema,
} from '../schemas/catalog-admin'
import {
  BAD_GATEWAY,
  BAD_REQUEST,
  FORBIDDEN,
  GATEWAY_TIMEOUT,
  NOT_FOUND,
  RATE_LIMITED,
  UNAUTHORIZED,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerCatalogAdminRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/catalog/bangumi/search',
    tags: ['admin', 'catalog'],
    summary: 'Search Bangumi subjects',
    security: sessionSecurity,
    request: {
      query: BangumiSearchQuerySchema,
    },
    responses: {
      200: ctx.jsonResponse('Search results', BangumiSearchResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      429: RATE_LIMITED,
      502: BAD_GATEWAY,
      504: GATEWAY_TIMEOUT,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/catalog/bangumi/import',
    tags: ['admin', 'catalog'],
    summary: 'Import a Bangumi subject into the catalog',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(BangumiImportInputSchema), required: true } },
    responses: {
      200: ctx.jsonResponse('Imported anime', CatalogImportResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      429: RATE_LIMITED,
      502: BAD_GATEWAY,
      504: GATEWAY_TIMEOUT,
    },
  })
}
