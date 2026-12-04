import { Controller, Get, Param, Query } from '@nestjs/common'
import { CatalogService } from './catalog.service'
import type { AnimeDetail, AnimeListResult, CalendarDay, EpisodeSummary } from './catalog.service'
import type { CatalogListQuery, CatalogSlugParams } from './dto'
import { CatalogListQuerySchema, CatalogSlugSchema } from './dto'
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
