import { Body, Controller, Delete, Get, Param, Put, Query, UseGuards } from '@nestjs/common'
import { SessionGuard } from '../auth/session.guard'
import type { AuthUser } from '../common/auth-user'
import { CurrentUser } from '../common/current-user.decorator'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import {
  animeIdParamsSchema,
  episodeIdParamsSchema,
  libraryListQuerySchema,
  progressHistoryQuerySchema,
  upsertLibraryEntrySchema,
  updateProgressSchema,
  type AnimeIdParams,
  type EpisodeIdParams,
  type LibraryListQuery,
  type ProgressHistoryQuery,
  type UpsertLibraryEntryInput,
  type UpdateProgressInput,
} from './dto'
import { LibraryService } from './library.service'

@Controller('library')
@UseGuards(SessionGuard)
export class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(libraryListQuerySchema)) query: LibraryListQuery,
  ) {
    return this.library.list(user.id, query)
  }

  @Get('continue')
  continueWatching(@CurrentUser() user: AuthUser) {
    return this.library.continueWatching(user.id)
  }

  @Get('stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.library.stats(user.id)
  }

  @Put(':animeId')
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(animeIdParamsSchema)) params: AnimeIdParams,
    @Body(new ZodValidationPipe(upsertLibraryEntrySchema)) body: UpsertLibraryEntryInput,
  ) {
    return this.library.setStatus(user.id, params.animeId, body.status)
  }

  @Delete(':animeId')
  remove(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(animeIdParamsSchema)) params: AnimeIdParams,
  ) {
    return this.library.remove(user.id, params.animeId)
  }
}

@Controller('progress')
@UseGuards(SessionGuard)
export class ProgressController {
  constructor(private readonly library: LibraryService) {}

  @Get('history')
  history(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(progressHistoryQuerySchema)) query: ProgressHistoryQuery,
  ) {
    return this.library.history(user.id, query)
  }

  @Put(':episodeId')
  updateProgress(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(episodeIdParamsSchema)) params: EpisodeIdParams,
    @Body(new ZodValidationPipe(updateProgressSchema)) body: UpdateProgressInput,
  ) {
    return this.library.updateProgress(user.id, params.episodeId, body)
  }
}
