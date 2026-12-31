import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV3,
} from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import { createContractContext } from './context'
import { registerAcquisitionsRssRoutes } from './routes/acquisitions-rss'
import { registerAcquisitionsTasksRoutes } from './routes/acquisitions-tasks'
import { registerAuthRoutes } from './routes/auth'
import { registerBangumiAuthRoutes } from './routes/bangumi-auth'
import { registerCatalogAdminRoutes } from './routes/catalog-admin'
import { registerCatalogRoutes } from './routes/catalog'
import { registerHealthRoutes } from './routes/health'
import { registerLibraryRoutes } from './routes/library'
import { registerObservabilityRoutes } from './routes/observability'
import { registerPlaybackRoutes } from './routes/playback'
import { registerRoomsRoutes } from './routes/rooms'
import { acquisitionRssSchemas } from './schemas/acquisitions-rss'
import { acquisitionTaskSchemas } from './schemas/acquisitions-tasks'
import { authSchemas } from './schemas/auth'
import { bangumiAuthSchemas } from './schemas/bangumi-auth'
import { catalogAdminSchemas } from './schemas/catalog-admin'
import { catalogSchemas } from './schemas/catalog'
import { commonSchemas } from './schemas/common'
import { healthSchemas } from './schemas/health'
import { librarySchemas } from './schemas/library'
import { observabilitySchemas } from './schemas/observability'
import { playbackSchemas } from './schemas/playback'
import { roomSchemas } from './schemas/rooms'

extendZodWithOpenApi(z)

const SESSION_COOKIE_NAME = 'eb_session'

export interface OpenApiOptions {
  serverUrl?: string
}

export function buildOpenApiDocument(options: OpenApiOptions = {}) {
  const registry = new OpenAPIRegistry()
  const ctx = createContractContext(registry, {
    ...commonSchemas,
    ...authSchemas,
    ...bangumiAuthSchemas,
    ...catalogSchemas,
    ...catalogAdminSchemas,
    ...librarySchemas,
    ...playbackSchemas,
    ...observabilitySchemas,
    ...acquisitionTaskSchemas,
    ...acquisitionRssSchemas,
    ...roomSchemas,
    ...healthSchemas,
  })

  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: SESSION_COOKIE_NAME,
    description:
      'HttpOnly session cookie issued by POST /api/auth/login. Change the name with SESSION_COOKIE.',
  })

  registerHealthRoutes(ctx)
  registerAuthRoutes(ctx)
  registerBangumiAuthRoutes(ctx)
  registerCatalogRoutes(ctx)
  registerCatalogAdminRoutes(ctx)
  registerLibraryRoutes(ctx)
  registerPlaybackRoutes(ctx)
  registerObservabilityRoutes(ctx)
  registerAcquisitionsTasksRoutes(ctx)
  registerAcquisitionsRssRoutes(ctx)
  registerRoomsRoutes(ctx)

  const generator = new OpenApiGeneratorV3(registry.definitions)
  return generator.generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'EasyBangumi API',
      version: '0.1.0',
      description:
        'HTTP API for the EasyBangumi web app. Generated from the NestJS/Zod contract in server/contract; do not edit docs/api/openapi.yaml by hand.',
    },
    servers: [{ url: options.serverUrl ?? 'http://localhost:3000' }],
    tags: [
      { name: 'health' },
      { name: 'auth' },
      { name: 'catalog' },
      { name: 'library' },
      { name: 'playback' },
      { name: 'rooms' },
      { name: 'admin' },
      { name: 'acquisitions' },
      { name: 'observability' },
    ],
  })
}
