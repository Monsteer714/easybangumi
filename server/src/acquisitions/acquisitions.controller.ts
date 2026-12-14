import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { AdminGuard } from '../auth/admin.guard'
import { SessionGuard } from '../auth/session.guard'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import { AcquisitionsService } from './acquisitions.service'
import {
  BatchTasksSchema,
  ConfirmMatchSchema,
  CreateFeedSchema,
  CreateMagnetSchema,
  BindRssItemSchema,
  FeedIdParamsSchema,
  RssItemIdParamsSchema,
  RssItemListQuerySchema,
  RssSyncJobIdParamsSchema,
  SyncFeedsSchema,
  TaskIdParamsSchema,
  TaskListQuerySchema,
  UpdateFeedSchema,
  type BatchTasksInput,
  type BindRssItemInput,
  type ConfirmMatchInput,
  type CreateFeedInput,
  type CreateMagnetInput,
  type FeedIdParams,
  type RssItemIdParams,
  type RssItemListQuery,
  type RssSyncJobIdParams,
  type SyncFeedsInput,
  type TaskIdParams,
  type TaskListQuery,
  type UpdateFeedInput,
} from './dto'

@Controller('admin')
@UseGuards(SessionGuard, AdminGuard)
export class AcquisitionsController {
  constructor(private readonly acquisitions: AcquisitionsService) {}

  @Post('acquisitions')
  createMagnet(
    @Body(new ZodValidationPipe(CreateMagnetSchema)) body: CreateMagnetInput,
  ) {
    return this.acquisitions.createMagnet(body)
  }

  @Get('tasks')
  listTasks(
    @Query(new ZodValidationPipe(TaskListQuerySchema)) query: TaskListQuery,
  ) {
    return this.acquisitions.listTasks(query)
  }

  @Post('tasks/batch')
  @HttpCode(HttpStatus.OK)
  batchTasks(@Body(new ZodValidationPipe(BatchTasksSchema)) body: BatchTasksInput) {
    return this.acquisitions.batchTasks(body)
  }

  @Get('tasks/:id')
  getTask(@Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams) {
    return this.acquisitions.getTask(params.id)
  }

  @Post('tasks/:id/retry')
  @HttpCode(HttpStatus.OK)
  retryTask(@Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams) {
    return this.acquisitions.retryTask(params.id)
  }

  @Post('tasks/:id/pause')
  @HttpCode(HttpStatus.OK)
  pauseTask(@Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams) {
    return this.acquisitions.pauseTask(params.id)
  }

  @Post('tasks/:id/resume')
  @HttpCode(HttpStatus.OK)
  resumeTask(@Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams) {
    return this.acquisitions.resumeTask(params.id)
  }

  @Delete('tasks/:id')
  deleteTask(@Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams) {
    return this.acquisitions.deleteTask(params.id)
  }

  @Post('tasks/:id/confirm')
  @HttpCode(HttpStatus.OK)
  confirmMatch(
    @Param(new ZodValidationPipe(TaskIdParamsSchema)) params: TaskIdParams,
    @Body(new ZodValidationPipe(ConfirmMatchSchema)) body: ConfirmMatchInput,
  ) {
    return this.acquisitions.confirmMatch(params.id, body)
  }

  @Get('feeds')
  listFeeds() {
    return this.acquisitions.listFeeds()
  }

  @Post('feeds/sync')
  @HttpCode(HttpStatus.ACCEPTED)
  syncFeed(
    @Body(new ZodValidationPipe(SyncFeedsSchema)) body: SyncFeedsInput,
  ) {
    return this.acquisitions.syncFeed(body.feedId, body.limit)
  }

  @Get('jobs/:id')
  getRssSyncJob(
    @Param(new ZodValidationPipe(RssSyncJobIdParamsSchema)) params: RssSyncJobIdParams,
  ) {
    return this.acquisitions.getRssSyncJob(params.id)
  }

  @Post('feeds')
  createFeed(
    @Body(new ZodValidationPipe(CreateFeedSchema)) body: CreateFeedInput,
  ) {
    return this.acquisitions.createFeed(body)
  }

  @Patch('feeds/:id')
  updateFeed(
    @Param(new ZodValidationPipe(FeedIdParamsSchema)) params: FeedIdParams,
    @Body(new ZodValidationPipe(UpdateFeedSchema)) body: UpdateFeedInput,
  ) {
    return this.acquisitions.updateFeed(params.id, body)
  }

  @Delete('feeds/:id')
  deleteFeed(@Param(new ZodValidationPipe(FeedIdParamsSchema)) params: FeedIdParams) {
    return this.acquisitions.deleteFeed(params.id)
  }

  @Get('rss/items')
  listRssItems(
    @Query(new ZodValidationPipe(RssItemListQuerySchema)) query: RssItemListQuery,
  ) {
    return this.acquisitions.listRssItems(query)
  }

  @Post('rss/items/:id/bind')
  @HttpCode(HttpStatus.OK)
  bindRssItem(
    @Param(new ZodValidationPipe(RssItemIdParamsSchema)) params: RssItemIdParams,
    @Body(new ZodValidationPipe(BindRssItemSchema)) body: BindRssItemInput,
  ) {
    return this.acquisitions.bindRssItem(params.id, body)
  }

  @Delete('rss/items/:id')
  ignoreRssItem(
    @Param(new ZodValidationPipe(RssItemIdParamsSchema)) params: RssItemIdParams,
  ) {
    return this.acquisitions.ignoreRssItem(params.id)
  }

  @Get('stats')
  stats() {
    return this.acquisitions.stats()
  }
}
