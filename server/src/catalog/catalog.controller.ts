import { Controller, Get, Param, Query } from '@nestjs/common'
import { CatalogService } from './catalog.service'
import type {
  AnimeDetail,
  AnimeListResult,
  AnimeUpdatesPage,
  CalendarDay,
  EpisodeSummary,
} from './catalog.service'
import type { CatalogListQuery, CatalogSlugParams, CatalogUpdatesQuery } from './dto'
import { CatalogListQuerySchema, CatalogSlugSchema, CatalogUpdatesQuerySchema } from './dto'
import { ZodValidationPipe } from '../common/zod-validation.pipe'

@Controller('anime')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(CatalogListQuerySchema)) query: CatalogListQuery,
  ): Promise<AnimeListResult> {
    return this.catalog.list(query)
  }

  @Get('calendar')
  calendar(): Promise<CalendarDay[]> {
    return this.catalog.calendar()
  }

  @Get('genres')
  genres(): Promise<string[]> {
    return this.catalog.listGenres()
  }

  @Get('updates')
  updates(
    @Query(new ZodValidationPipe(CatalogUpdatesQuerySchema)) query: CatalogUpdatesQuery,
  ): Promise<AnimeUpdatesPage> {
    return this.catalog.updates(query)
  }

  @Get(':slug/episodes')
  episodes(
    @Param(new ZodValidationPipe(CatalogSlugSchema)) params: CatalogSlugParams,
  ): Promise<EpisodeSummary[]> {
    return this.catalog.getEpisodesBySlug(params.slug)
  }

  @Get(':slug')
  detail(
    @Param(new ZodValidationPipe(CatalogSlugSchema)) params: CatalogSlugParams,
  ): Promise<AnimeDetail> {
    return this.catalog.getBySlug(params.slug)
  }
}
