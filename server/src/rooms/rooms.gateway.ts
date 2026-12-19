import { HttpException } from '@nestjs/common'
import {
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
} from '@nestjs/websockets'
import type { DefaultEventsMap, Server, Socket } from 'socket.io'
import type { ZodType } from 'zod'
import { AuthService } from '../auth/auth.service'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import {
  RoomChatEventSchema,
  RoomControlEventSchema,
  RoomEpisodeEventSchema,
  RoomJoinEventSchema,
  RoomLeaveEventSchema,
  RoomPingEventSchema,
} from './dto'
import { RoomsService, type RoomMemberView } from './rooms.service'

interface RoomSocketData {
  user?: AuthUser
  sessionToken?: string
  roomId?: string
}

interface RoomSession {
  user: AuthUser
  token: string
}

type RoomSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, RoomSocketData>

interface RoomErrorPayload {
  code: string
  message: string
}

function readSessionToken(cookieHeader: string | string[] | undefined): string | undefined {
  const header = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader
  if (!header) {
    return undefined
  }

  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) {
      continue
    }

    const name = part.slice(0, separator).trim()
    if (name !== env.SESSION_COOKIE) {
      continue
    }

    const value = part.slice(separator + 1).trim()
    if (!value) {
      return undefined
    }

    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  return undefined
}

@WebSocketGateway({
  namespace: '/rooms',
  cors: {
    origin: env.WEB_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    credentials: true,
  },
})
export class RoomsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server

  constructor(
    private readonly rooms: RoomsService,
    private readonly auth: AuthService,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      const roomSocket = socket as RoomSocket
      void this.authenticate(roomSocket)
        .then((session) => {
          if (!session) {
            next(new Error('Unauthorized'))
            return
          }
          roomSocket.data.user = session.user
          roomSocket.data.sessionToken = session.token
          next()
        })
        .catch(() => next(new Error('Unauthorized')))
    })
  }

  async handleConnection(client: RoomSocket): Promise<void> {
    const session =
      client.data.user && client.data.sessionToken
        ? { user: client.data.user, token: client.data.sessionToken }
        : await this.authenticate(client)
    if (!session) {
      client.emit('room:error', {
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
      } satisfies RoomErrorPayload)
      client.disconnect(true)
      return
    }

    client.data.user = session.user
    client.data.sessionToken = session.token
  }

  async handleDisconnect(client: RoomSocket): Promise<void> {
    const roomId = client.data.roomId
    client.data.roomId = undefined
    if (!roomId) {
      return
    }

    await this.broadcastPresence(roomId)
  }

  @SubscribeMessage('room:join')
  async onJoin(client: RoomSocket, payload: unknown): Promise<unknown> {
    return this.handleEvent(client, async () => {
      const user = this.requireUser(client)
      const input = this.parsePayload(RoomJoinEventSchema, payload)
      const snapshot = await this.rooms.join(input.roomId, user.id)

      const previousRoomId = client.data.roomId
      if (previousRoomId && previousRoomId !== snapshot.room.id) {
        await client.leave(previousRoomId)
        await this.broadcastPresence(previousRoomId)
      }

      client.data.roomId = snapshot.room.id
      await client.join(snapshot.room.id)
      client.emit('room:snapshot', snapshot)
      this.emitPresence(snapshot.room.id, snapshot.members)

      return snapshot
    })
  }

  @SubscribeMessage('room:leave')
  async onLeave(client: RoomSocket, payload: unknown): Promise<unknown> {
    return this.handleEvent(client, async () => {
      const user = this.requireUser(client)
      const input = this.parsePayload(RoomLeaveEventSchema, payload)
      const target = input?.roomId ?? client.data.roomId
      if (!target) {
        throw new WsException({ code: 'NOT_IN_ROOM', message: 'Join a room first' })
      }

      const result = await this.rooms.leave(target, user.id)
      await client.leave(result.roomId)
      if (client.data.roomId === result.roomId) {
        client.data.roomId = undefined
      }
      await this.broadcastPresence(result.roomId)

      return result
    })
  }

  @SubscribeMessage('room:control')
  async onControl(client: RoomSocket, payload: unknown): Promise<unknown> {
    return this.handleEvent(client, async () => {
      const user = await this.requireFreshUser(client)
      const roomId = client.data.roomId
      if (!roomId) {
        throw new WsException({ code: 'NOT_IN_ROOM', message: 'Join a room first' })
      }

      const input = this.parsePayload(RoomControlEventSchema, payload)
      const state = await this.rooms.updateState(roomId, user.id, input)
      const message = { state, serverNow: Date.now() }

      this.server.to(roomId).emit('room:state', message)
      return message
    })
  }

  @SubscribeMessage('room:episode')
  async onEpisode(client: RoomSocket, payload: unknown): Promise<unknown> {
    return this.handleEvent(client, async () => {
      const user = await this.requireFreshUser(client)
      const roomId = client.data.roomId
      if (!roomId) {
        throw new WsException({ code: 'NOT_IN_ROOM', message: 'Join a room first' })
      }

      const input = this.parsePayload(RoomEpisodeEventSchema, payload)
      const update = await this.rooms.switchEpisode(roomId, user.id, input)

      this.server.to(roomId).emit('room:episode', update)
      return update
    })
  }

  @SubscribeMessage('room:chat')
  async onChat(client: RoomSocket, payload: unknown): Promise<unknown> {
    return this.handleEvent(client, async () => {
      const user = await this.requireFreshUser(client)
      const roomId = client.data.roomId
      if (!roomId) {
        throw new WsException({ code: 'NOT_IN_ROOM', message: 'Join a room first' })
      }

      const input = this.parsePayload(RoomChatEventSchema, payload)
      const message = await this.rooms.addMessage(roomId, user.id, input.text)

      this.server.to(roomId).emit('room:chat', { message })
      return { message }
    })
  }

  @SubscribeMessage('room:ping')
  onPing(client: RoomSocket, payload: unknown): { serverNow: number } {
    const parsed = RoomPingEventSchema.safeParse(payload ?? {})
    const t0 = parsed.success ? (parsed.data.t0 ?? null) : null
    const serverNow = Date.now()

    client.emit('room:pong', { t0, serverNow })
    return { serverNow }
  }

  private async handleEvent<T>(
    client: RoomSocket,
    handler: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await handler()
    } catch (error) {
      const payload = this.emitRoomError(client, error)
      if (payload.code === 'UNAUTHORIZED') {
        client.disconnect(true)
      }
      return undefined
    }
  }

  private async authenticate(client: RoomSocket): Promise<RoomSession | null> {
    try {
      const token = readSessionToken(client.handshake.headers.cookie)
      if (!token) {
        return null
      }
      const user = await this.auth.validateSession(token)
      return user ? { user, token } : null
    } catch {
      return null
    }
  }

  // Control and chat re-check the stored session token so an invalidated
  // session (logout, revocation, password change, expiry) cannot keep driving it.
  private async requireFreshUser(client: RoomSocket): Promise<AuthUser> {
    const token = client.data.sessionToken
    let user: AuthUser | null
    try {
      user = token ? await this.auth.validateSession(token) : null
    } catch {
      user = null
    }

    if (!user || !client.data.user || user.id !== client.data.user.id) {
      client.data.user = undefined
      client.data.sessionToken = undefined
      throw new WsException({ code: 'UNAUTHORIZED', message: 'Authentication required' })
    }

    client.data.user = user
    return user
  }

  private requireUser(client: RoomSocket): AuthUser {
    const user = client.data.user
    if (!user) {
      throw new WsException({ code: 'UNAUTHORIZED', message: 'Authentication required' })
    }
    return user
  }

  private parsePayload<T>(schema: ZodType<T>, payload: unknown): T {
    const result = schema.safeParse(payload ?? {})
    if (!result.success) {
      throw new WsException({ code: 'BAD_PAYLOAD', message: 'Invalid event payload' })
    }
    return result.data
  }

  // Presence is the persisted RoomMember roster, not a live online-viewer count.
  private emitPresence(roomId: string, members: RoomMemberView[]): void {
    this.server.to(roomId).emit('room:presence', { roomId, members })
  }

  private async broadcastPresence(roomId: string): Promise<void> {
    try {
      const snapshot = await this.rooms.get(roomId)
      this.emitPresence(snapshot.room.id, snapshot.members)
    } catch {
      return
    }
  }

  private emitRoomError(client: RoomSocket, error: unknown): RoomErrorPayload {
    const payload = this.describeError(error)
    client.emit('room:error', payload)
    return payload
  }

  private describeError(error: unknown): RoomErrorPayload {
    if (error instanceof WsException) {
      const value = error.getError()
      if (typeof value === 'string') {
        return { code: 'WS_ERROR', message: value }
      }
      if (this.isRecord(value)) {
        return {
          code: typeof value.code === 'string' ? value.code : 'WS_ERROR',
          message: typeof value.message === 'string' ? value.message : 'Room event failed',
        }
      }
      return { code: 'WS_ERROR', message: 'Room event failed' }
    }

    if (error instanceof HttpException) {
      const response = error.getResponse()
      const message =
        typeof response === 'string'
          ? response
          : this.isRecord(response) && typeof response.message === 'string'
            ? response.message
            : error.message

      return { code: this.errorCode(error.getStatus()), message }
    }

    return { code: 'INTERNAL', message: 'Internal room error' }
  }

  private errorCode(status: number): string {
    switch (status) {
      case 400:
        return 'BAD_REQUEST'
      case 401:
        return 'UNAUTHORIZED'
      case 403:
        return 'FORBIDDEN'
      case 404:
        return 'NOT_FOUND'
      case 409:
        return 'CONFLICT'
      default:
        return 'INTERNAL'
    }
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
  }
}
