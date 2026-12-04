import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { SessionGuard } from '../auth/session.guard'
import type { AuthUser } from '../common/auth-user'
import { CurrentUser } from '../common/current-user.decorator'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import {
  AddMessageSchema,
  CreateRoomSchema,
  ListMessagesQuerySchema,
  type AddMessageInput,
  type CreateRoomInput,
  type ListMessagesQueryInput,
} from './dto'
import { RoomsService } from './rooms.service'

@Controller('rooms')
@UseGuards(SessionGuard)
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Get()
  list(): ReturnType<RoomsService['listOpen']> {
    return this.rooms.listOpen()
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateRoomSchema)) body: CreateRoomInput,
  ): ReturnType<RoomsService['create']> {
    return this.rooms.create(user.id, body)
  }

  @Get(':id')
  get(@Param('id') id: string): ReturnType<RoomsService['get']> {
    return this.rooms.get(id)
  }

  @Post(':id/join')
  @HttpCode(HttpStatus.OK)
  join(@Param('id') id: string, @CurrentUser() user: AuthUser): ReturnType<RoomsService['join']> {
    return this.rooms.join(id, user.id)
  }

  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  leave(@Param('id') id: string, @CurrentUser() user: AuthUser): ReturnType<RoomsService['leave']> {
    return this.rooms.leave(id, user.id)
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  close(@Param('id') id: string, @CurrentUser() user: AuthUser): ReturnType<RoomsService['close']> {
    return this.rooms.close(id, user.id)
  }

  @Get(':id/messages')
  messages(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMessagesQuerySchema)) query: ListMessagesQueryInput,
  ): ReturnType<RoomsService['listMessages']> {
    return this.rooms.listMessages(id, user.id, query.limit)
  }

  @Post(':id/messages')
  addMessage(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(AddMessageSchema)) body: AddMessageInput,
  ): ReturnType<RoomsService['addMessage']> {
    return this.rooms.addMessage(id, user.id, body.body)
  }
}
