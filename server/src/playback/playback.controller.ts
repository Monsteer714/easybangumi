import { Controller, Get, Param, UseGuards } from '@nestjs/common'
import { SessionGuard } from '../auth/session.guard'
import type { AuthUser } from '../common/auth-user'
import { CurrentUser } from '../common/current-user.decorator'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import {
  playbackAnimeEpisodeParamsSchema,
  playbackEpisodeParamsSchema,
  type PlaybackAnimeEpisodeParams,
  type PlaybackEpisodeParams,
} from './dto'
import { PlaybackService } from './playback.service'

@Controller('playback')
@UseGuards(SessionGuard)
export class PlaybackController {
  constructor(private readonly playback: PlaybackService) {}

  @Get('episodes/:episodeId')
  byEpisodeId(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(playbackEpisodeParamsSchema)) params: PlaybackEpisodeParams,
  ) {
    return this.playback.byEpisodeId(user.id, params.episodeId)
  }

  @Get('anime/:slug/episodes/:number')
  byAnimeEpisode(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(playbackAnimeEpisodeParamsSchema))
    params: PlaybackAnimeEpisodeParams,
  ) {
    return this.playback.byAnimeEpisode(user.id, params.slug, params.number)
  }
}
