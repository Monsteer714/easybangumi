import { Controller, Get, Param, UseGuards } from '@nestjs/common'
import { SessionGuard } from '../auth/session.guard'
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
    @Param(new ZodValidationPipe(playbackEpisodeParamsSchema)) params: PlaybackEpisodeParams,
  ) {
    return this.playback.byEpisodeId(params.episodeId)
  }

  @Get('anime/:slug/episodes/:number')
  byAnimeEpisode(
    @Param(new ZodValidationPipe(playbackAnimeEpisodeParamsSchema))
    params: PlaybackAnimeEpisodeParams,
  ) {
    return this.playback.byAnimeEpisode(params.slug, params.number)
  }
}
