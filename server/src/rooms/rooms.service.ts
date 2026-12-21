import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Prisma, RoomRole, RoomStatus } from '@prisma/client'
import { randomInt } from 'node:crypto'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateRoomInput, RoomEpisodeEventInput, UpdateRoomStateInput } from './dto'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 4
const CODE_ATTEMPTS = 10
const CREATE_ATTEMPTS = 5

const userSelect = {
  id: true,
  username: true,
  name: true,
} satisfies Prisma.UserSelect

const animeSelect = {
  id: true,
  slug: true,
  titleCn: true,
  titleJa: true,
  coverPath: true,
  year: true,
  totalEpisodes: true,
} satisfies Prisma.AnimeSelect

const episodeSelect = {
  id: true,
  number: true,
  title: true,
  titleJa: true,
  durationSec: true,
  anime: { select: animeSelect },
} satisfies Prisma.EpisodeSelect

const roomDetailInclude = {
  host: { select: userSelect },
  episode: { select: episodeSelect },
  members: {
    orderBy: { joinedAt: 'asc' },
    include: { user: { select: userSelect } },
  },
} satisfies Prisma.RoomInclude

const roomListInclude = {
  host: { select: userSelect },
  episode: { select: episodeSelect },
  _count: { select: { members: true } },
} satisfies Prisma.RoomInclude

const messageInclude = {
  user: { select: userSelect },
} satisfies Prisma.RoomMessageInclude

const roomStateSelect = {
  id: true,
  episodeId: true,
  hostId: true,
  currentTime: true,
  playing: true,
  version: true,
  updatedAt: true,
  status: true,
} satisfies Prisma.RoomSelect

type RoomDetail = Prisma.RoomGetPayload<{ include: typeof roomDetailInclude }>
type RoomBase = Omit<RoomDetail, 'members'>
type RoomStateSource = Pick<
  RoomDetail,
  'id' | 'episodeId' | 'hostId' | 'currentTime' | 'playing' | 'version' | 'updatedAt' | 'status'
>
type MessageWithUser = Prisma.RoomMessageGetPayload<{ include: typeof messageInclude }>

export interface RoomUserSummary {
  id: string
  username: string
  name: string
}

export interface RoomAnimeSummary {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  coverPath: string | null
  year: number | null
  totalEpisodes: number | null
}

export interface RoomEpisodeSummary {
  id: string
  number: number
  title: string | null
  titleJa: string | null
  durationSec: number | null
  anime: RoomAnimeSummary
}

export interface RoomSummary {
  id: string
  code: string
  name: string
  hostId: string
  episodeId: string
  status: RoomStatus
  currentTime: number
  playing: boolean
  version: number
  createdAt: Date
  updatedAt: Date
  host: RoomUserSummary
  episode: RoomEpisodeSummary
  memberCount: number
}

export interface RoomPlaybackState {
  roomId: string
  episodeId: string
  hostId: string
  currentTime: number
  playing: boolean
  version: number
  updatedAt: number
  status: 'playing' | 'paused' | 'buffering'
}

export interface RoomMemberView {
  userId: string
  role: RoomRole
  joinedAt: Date
  lastSeenAt: Date
  user: RoomUserSummary
}

export interface RoomSnapshot {
  state: RoomPlaybackState
  serverNow: number
  members: RoomMemberView[]
  room: RoomSummary
}

export interface RoomEpisodeUpdate {
  room: RoomSummary
  state: RoomPlaybackState
  serverNow: number
}

export interface RoomMessageView {
  id: string
  roomId: string
  userId: string
  senderId: string
  body: string
  createdAt: Date
  user: RoomUserSummary
}

@Injectable()
export class RoomsService {
  constructor(private readonly prisma: PrismaService) {}

  async listOpen(): Promise<RoomSummary[]> {
    const rooms = await this.prisma.room.findMany({
      where: { status: RoomStatus.OPEN },
      orderBy: { updatedAt: 'desc' },
      include: roomListInclude,
    })

    return rooms.map((room) => this.toRoomSummary(room, room._count.members))
  }

  async create(hostId: string, input: CreateRoomInput): Promise<RoomSnapshot> {
    const episode = await this.prisma.episode.findUnique({
      where: { id: input.episodeId },
      select: episodeSelect,
    })
    if (!episode) {
      throw new NotFoundException('Episode not found')
    }

    const name = input.name?.trim() || this.defaultRoomName(episode)

    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
      const code = await this.allocateCode()
      try {
        const room = await this.prisma.room.create({
          data: {
            code,
            name,
            hostId,
            episodeId: episode.id,
            status: RoomStatus.OPEN,
            members: {
              create: {
                userId: hostId,
                role: RoomRole.HOST,
              },
            },
          },
          include: roomDetailInclude,
        })
        return this.snapshot(room)
      } catch (error) {
        if (this.isUniqueCodeConflict(error)) {
          continue
        }
        throw error
      }
    }

    throw new ServiceUnavailableException('Unable to allocate a room code')
  }

  async get(roomIdOrCode: string): Promise<RoomSnapshot> {
    return this.snapshot(await this.requireRoom(roomIdOrCode))
  }

  async join(roomIdOrCode: string, userId: string): Promise<RoomSnapshot> {
    const room = await this.requireRoom(roomIdOrCode)
    if (room.status === RoomStatus.CLOSED) {
      throw new ConflictException('Room is closed')
    }

    const isHost = room.hostId === userId
    await this.prisma.roomMember.upsert({
      where: {
        roomId_userId: {
          roomId: room.id,
          userId,
        },
      },
      create: {
        roomId: room.id,
        userId,
        role: isHost ? RoomRole.HOST : RoomRole.GUEST,
      },
      update: {
        lastSeenAt: new Date(),
        ...(isHost ? { role: RoomRole.HOST } : {}),
      },
    })

    return this.snapshot(await this.requireRoom(room.id))
  }

  async leave(
    roomIdOrCode: string,
    userId: string,
  ): Promise<{ roomId: string; userId: string; left: true }> {
    const room = await this.requireRoom(roomIdOrCode)
    await this.prisma.roomMember.deleteMany({
      where: { roomId: room.id, userId },
    })

    return { roomId: room.id, userId, left: true }
  }

  async close(roomIdOrCode: string, userId: string): Promise<RoomSnapshot> {
    const room = await this.requireRoom(roomIdOrCode)
    if (room.hostId !== userId) {
      throw new ForbiddenException('Only the host can close the room')
    }

    const closed = await this.prisma.room.update({
      where: { id: room.id },
      data: { status: RoomStatus.CLOSED },
      include: roomDetailInclude,
    })

    return this.snapshot(closed)
  }

  async listMessages(roomIdOrCode: string, userId: string, limit = 50): Promise<RoomMessageView[]> {
    const room = await this.requireRoom(roomIdOrCode)
    await this.requireMembership(room.id, userId)
    const take = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 50, 1), 100)

    const messages = await this.prisma.roomMessage.findMany({
      where: { roomId: room.id },
      orderBy: { createdAt: 'desc' },
      take,
      include: messageInclude,
    })

    return messages.reverse().map((message) => this.toMessage(message))
  }

  async addMessage(roomIdOrCode: string, userId: string, body: string): Promise<RoomMessageView> {
    const room = await this.requireRoom(roomIdOrCode)
    await this.requireMembership(room.id, userId)
    if (room.status === RoomStatus.CLOSED) {
      throw new ConflictException('Room is closed')
    }

    const text = body.trim()
    if (text.length < 1 || text.length > 200) {
      throw new BadRequestException('Message must be between 1 and 200 characters')
    }

    const message = await this.prisma.roomMessage.create({
      data: {
        roomId: room.id,
        userId,
        body: text,
      },
      include: messageInclude,
    })

    return this.toMessage(message)
  }

  async updateState(
    roomIdOrCode: string,
    userId: string,
    input: UpdateRoomStateInput,
  ): Promise<RoomPlaybackState> {
    if (!Number.isInteger(input.version) || input.version < 0) {
      throw new BadRequestException('Room state version is required')
    }

    const room = await this.requireRoom(roomIdOrCode)
    if (room.status === RoomStatus.CLOSED) {
      throw new ConflictException('Room is closed')
    }

    const member = room.members.find((entry) => entry.userId === userId)
    const canControl = room.hostId === userId || member?.role === RoomRole.CO_HOST
    if (!canControl) {
      throw new ForbiddenException('Only the host or co-host can control playback')
    }

    const currentTime = this.clampTime(input.time, room.episode.durationSec)
    const playing = input.action === 'play' ? true : input.action === 'seek' ? room.playing : false

    // Match the client's version in the same statement that increments it, so
    // two controls based on the same snapshot cannot both succeed.
    const result = await this.prisma.room.updateMany({
      where: {
        id: room.id,
        version: input.version,
        status: RoomStatus.OPEN,
      },
      data: {
        currentTime,
        playing,
        version: { increment: 1 },
      },
    })
    if (result.count !== 1) {
      throw new ConflictException('Room state version mismatch')
    }

    const updated = await this.prisma.room.findUnique({
      where: { id: room.id },
      select: roomStateSelect,
    })
    if (!updated) {
      throw new NotFoundException('Room not found')
    }

    return this.toState(updated, input.action === 'buffering' ? 'buffering' : undefined)
  }

  async switchEpisode(
    roomIdOrCode: string,
    userId: string,
    input: RoomEpisodeEventInput,
  ): Promise<RoomEpisodeUpdate> {
    if (!Number.isInteger(input.version) || input.version < 0) {
      throw new BadRequestException('Room state version is required')
    }

    const room = await this.requireRoom(roomIdOrCode)
    if (room.status === RoomStatus.CLOSED) {
      throw new ConflictException('Room is closed')
    }

    const member = room.members.find((entry) => entry.userId === userId)
    const canControl = room.hostId === userId || member?.role === RoomRole.CO_HOST
    if (!canControl) {
      throw new ForbiddenException('Only the host or co-host can switch episodes')
    }

    const target = await this.prisma.episode.findUnique({
      where: { id: input.episodeId },
      select: episodeSelect,
    })
    if (!target) {
      throw new NotFoundException('Episode not found')
    }
    if (target.anime.id !== room.episode.anime.id) {
      throw new BadRequestException('Episode must belong to the same anime')
    }

    // Keep the same optimistic concurrency guard as playback controls and
    // start the new episode immediately for every member.
    const result = await this.prisma.room.updateMany({
      where: {
        id: room.id,
        version: input.version,
        status: RoomStatus.OPEN,
      },
      data: {
        episodeId: target.id,
        currentTime: 0,
        playing: true,
        version: { increment: 1 },
      },
    })
    if (result.count !== 1) {
      throw new ConflictException('Room state version mismatch')
    }

    const updated = await this.prisma.room.findUnique({
      where: { id: room.id },
      include: roomDetailInclude,
    })
    if (!updated) {
      throw new NotFoundException('Room not found')
    }

    const snapshot = this.snapshot(updated)
    return { room: snapshot.room, state: snapshot.state, serverNow: snapshot.serverNow }
  }

  snapshot(room: RoomDetail): RoomSnapshot {
    return {
      state: this.toState(room),
      serverNow: Date.now(),
      members: room.members.map((member) => this.toMember(member)),
      room: this.toRoomSummary(room, room.members.length),
    }
  }

  private async requireRoom(roomIdOrCode: string): Promise<RoomDetail> {
    const value = roomIdOrCode.trim()
    const room = value
      ? await this.prisma.room.findFirst({
          where: {
            OR: [{ id: value }, { code: value.toUpperCase() }],
          },
          include: roomDetailInclude,
        })
      : null

    if (!room) {
      throw new NotFoundException('Room not found')
    }
    return room
  }

  private async requireMembership(roomId: string, userId: string): Promise<void> {
    const member = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { userId: true },
    })
    if (!member) {
      throw new ForbiddenException('Only room members can access messages')
    }
  }

  private async allocateCode(): Promise<string> {
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
      const code = this.generateCode()
      const existing = await this.prisma.room.findUnique({
        where: { code },
        select: { id: true },
      })
      if (!existing) {
        return code
      }
    }

    throw new ServiceUnavailableException('Unable to allocate a room code')
  }

  private generateCode(): string {
    let suffix = ''
    for (let index = 0; index < CODE_LENGTH; index++) {
      suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    }
    return `EBG-${suffix}`
  }

  private defaultRoomName(episode: { number: number; anime: { titleCn: string } }): string {
    const number = Number.isInteger(episode.number)
      ? String(episode.number)
      : String(episode.number)
    return `${episode.anime.titleCn} · 第 ${number} 话`.slice(0, 80)
  }

  private clampTime(time: number, durationSec: number | null): number {
    if (!Number.isFinite(time)) {
      return 0
    }
    const max = durationSec !== null && durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER
    return Math.min(Math.max(time, 0), max)
  }

  private toState(room: RoomStateSource, statusOverride?: 'buffering'): RoomPlaybackState {
    return {
      roomId: room.id,
      episodeId: room.episodeId,
      hostId: room.hostId,
      currentTime: room.currentTime,
      playing: room.playing,
      version: room.version,
      updatedAt: room.updatedAt.getTime(),
      status: statusOverride ?? (room.playing ? 'playing' : 'paused'),
    }
  }

  private toRoomSummary(room: RoomBase, memberCount: number): RoomSummary {
    return {
      id: room.id,
      code: room.code,
      name: room.name,
      hostId: room.hostId,
      episodeId: room.episodeId,
      status: room.status,
      currentTime: room.currentTime,
      playing: room.playing,
      version: room.version,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      host: room.host,
      episode: room.episode,
      memberCount,
    }
  }

  private toMember(member: RoomDetail['members'][number]): RoomMemberView {
    return {
      userId: member.userId,
      role: member.role,
      joinedAt: member.joinedAt,
      lastSeenAt: member.lastSeenAt,
      user: member.user,
    }
  }

  private toMessage(message: MessageWithUser): RoomMessageView {
    return {
      id: message.id,
      roomId: message.roomId,
      userId: message.userId,
      senderId: message.userId,
      body: message.body,
      createdAt: message.createdAt,
      user: message.user,
    }
  }

  private isUniqueCodeConflict(error: unknown): boolean {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
      return false
    }
    return (error as { code?: unknown }).code === 'P2002'
  }
}
