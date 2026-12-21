import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import type { RoomEpisodeEventInput, UpdateRoomStateInput } from './dto'
import { RoomsService } from './rooms.service'

const now = new Date('2026-01-01T00:00:00.000Z')

function makeUser(id = 'u1', name = 'Host') {
  return { id, username: `${id}-username`, name }
}

function makeAnime() {
  return {
    id: 'a1',
    slug: 'test-anime',
    titleCn: '测试番剧',
    titleJa: 'テストアニメ',
    coverPath: null,
    year: 2026,
    totalEpisodes: 12,
  }
}

function makeEpisode(
  overrides: {
    id?: string
    number?: number
    title?: string | null
    titleJa?: string | null
    durationSec?: number | null
  } = {},
) {
  return {
    id: overrides.id ?? 'e1',
    number: overrides.number ?? 1,
    title: overrides.title === undefined ? '第一话' : overrides.title,
    titleJa: overrides.titleJa ?? null,
    durationSec: overrides.durationSec === undefined ? 1440 : overrides.durationSec,
    anime: makeAnime(),
  }
}

function makeMember(userId = 'u1', role: 'HOST' | 'CO_HOST' | 'GUEST' = 'HOST', name = 'Member') {
  return {
    roomId: 'r1',
    userId,
    role,
    joinedAt: now,
    lastSeenAt: now,
    user: makeUser(userId, name),
  }
}

function makeRoom(
  options: {
    id?: string
    code?: string
    name?: string
    hostId?: string
    status?: 'OPEN' | 'CLOSED'
    currentTime?: number
    playing?: boolean
    version?: number
    durationSec?: number | null
    episode?: ReturnType<typeof makeEpisode>
    members?: ReturnType<typeof makeMember>[]
  } = {},
) {
  const hostId = options.hostId ?? 'u1'
  return {
    id: options.id ?? 'r1',
    code: options.code ?? 'EBG-ABCD',
    name: options.name ?? 'Test room',
    hostId,
    episodeId: 'e1',
    status: options.status ?? 'OPEN',
    currentTime: options.currentTime ?? 0,
    playing: options.playing ?? false,
    version: options.version ?? 0,
    createdAt: now,
    updatedAt: now,
    host: makeUser(hostId),
    episode:
      options.episode ??
      makeEpisode({
        durationSec: options.durationSec === undefined ? 1440 : options.durationSec,
      }),
    members: options.members ?? [makeMember(hostId)],
  }
}

function makeMessage(id: string, body: string, createdAt: Date, userId = 'u1') {
  return {
    id,
    roomId: 'r1',
    userId,
    body,
    createdAt,
    user: makeUser(userId),
  }
}

function createPrismaMock() {
  return {
    episode: {
      findUnique: vi.fn(),
    },
    room: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    roomMember: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    roomMessage: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
  }
}

function createService(prisma: ReturnType<typeof createPrismaMock>) {
  return new RoomsService(prisma as unknown as PrismaService)
}

describe('RoomsService', () => {
  describe('listOpen', () => {
    it('returns open room summaries with member counts', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findMany.mockResolvedValue([{ ...makeRoom(), _count: { members: 2 } }])

      const result = await service.listOpen()

      expect(prisma.room.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'OPEN' },
          orderBy: { updatedAt: 'desc' },
        }),
      )
      expect(result).toHaveLength(1)
      expect(result[0].memberCount).toBe(2)
      expect(result[0].host).toEqual(makeUser())
      expect(result[0].host).not.toHaveProperty('passwordHash')
    })
  })

  describe('create', () => {
    it('validates the episode, uses a generated code, and creates a host member', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.episode.findUnique.mockResolvedValue(makeEpisode())
      prisma.room.findUnique.mockResolvedValueOnce({ id: 'taken' }).mockResolvedValueOnce(null)
      prisma.room.create.mockResolvedValue(makeRoom({ name: 'Watch party' }))

      const snapshot = await service.create('u1', { episodeId: 'e1', name: 'Watch party' })

      expect(prisma.room.findUnique).toHaveBeenCalledTimes(2)
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            code: expect.stringMatching(/^EBG-[A-Z2-9]{4}$/),
            name: 'Watch party',
            hostId: 'u1',
            episodeId: 'e1',
            status: 'OPEN',
            members: { create: { userId: 'u1', role: 'HOST' } },
          }),
        }),
      )
      expect(snapshot.state.roomId).toBe('r1')
      expect(snapshot.room.memberCount).toBe(1)
    })

    it('derives a default name from the episode anime', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.episode.findUnique.mockResolvedValue(makeEpisode())
      prisma.room.findUnique.mockResolvedValue(null)
      prisma.room.create.mockResolvedValue(makeRoom())

      await service.create('u1', { episodeId: 'e1' })

      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: '测试番剧 · 第 1 话' }),
        }),
      )
    })

    it('retries when the database rejects a duplicate code', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.episode.findUnique.mockResolvedValue(makeEpisode())
      prisma.room.findUnique.mockResolvedValue(null)
      prisma.room.create.mockRejectedValueOnce({ code: 'P2002' }).mockResolvedValueOnce(makeRoom())

      const snapshot = await service.create('u1', { episodeId: 'e1' })

      expect(prisma.room.create).toHaveBeenCalledTimes(2)
      expect(snapshot.room.id).toBe('r1')
    })

    it('fails when no unused code can be found', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.episode.findUnique.mockResolvedValue(makeEpisode())
      prisma.room.findUnique.mockResolvedValue({ id: 'taken' })

      await expect(service.create('u1', { episodeId: 'e1' })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      )
      expect(prisma.room.create).not.toHaveBeenCalled()
    })

    it('rejects an unknown episode', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.episode.findUnique.mockResolvedValue(null)

      await expect(service.create('u1', { episodeId: 'missing' })).rejects.toBeInstanceOf(
        NotFoundException,
      )
      expect(prisma.room.create).not.toHaveBeenCalled()
    })
  })

  describe('join and leave', () => {
    it('upserts a guest membership and returns the refreshed snapshot', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const joined = makeRoom({
        members: [makeMember('u1', 'HOST'), makeMember('u2', 'GUEST', 'Guest')],
      })
      prisma.room.findFirst.mockResolvedValueOnce(makeRoom()).mockResolvedValueOnce(joined)
      prisma.roomMember.upsert.mockResolvedValue(makeMember('u2', 'GUEST'))

      const snapshot = await service.join('EBG-ABCD', 'u2')

      expect(prisma.roomMember.upsert).toHaveBeenCalledWith({
        where: { roomId_userId: { roomId: 'r1', userId: 'u2' } },
        create: { roomId: 'r1', userId: 'u2', role: 'GUEST' },
        update: expect.objectContaining({ lastSeenAt: expect.any(Date) }),
      })
      expect(snapshot.members.map((member) => member.userId)).toEqual(['u1', 'u2'])
    })

    it('rejects joining a closed room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ status: 'CLOSED' }))

      await expect(service.join('r1', 'u2')).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.roomMember.upsert).not.toHaveBeenCalled()
    })

    it('removes membership idempotently on leave', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.deleteMany.mockResolvedValue({ count: 1 })

      const result = await service.leave('EBG-ABCD', 'u2')

      expect(prisma.roomMember.deleteMany).toHaveBeenCalledWith({
        where: { roomId: 'r1', userId: 'u2' },
      })
      expect(result).toEqual({ roomId: 'r1', userId: 'u2', left: true })
    })
  })

  describe('close', () => {
    it('lets the host close an open room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.room.update.mockResolvedValue(makeRoom({ status: 'CLOSED' }))

      const snapshot = await service.close('r1', 'u1')

      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'r1' },
          data: { status: 'CLOSED' },
        }),
      )
      expect(snapshot.room.status).toBe('CLOSED')
    })

    it('rejects non-host users', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())

      await expect(service.close('r1', 'u2')).rejects.toBeInstanceOf(ForbiddenException)
      expect(prisma.room.update).not.toHaveBeenCalled()
    })
  })

  describe('updateState', () => {
    it('clamps seek time to the episode duration and increments the version atomically', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({ currentTime: 10, playing: true, version: 2 })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({
        ...room,
        currentTime: 1440,
        playing: true,
        version: 3,
      })

      const state = await service.updateState('r1', 'u1', {
        action: 'seek',
        time: 5000,
        version: 2,
      })

      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: { id: 'r1', version: 2, status: 'OPEN' },
        data: { currentTime: 1440, playing: true, version: { increment: 1 } },
      })
      expect(prisma.room.update).not.toHaveBeenCalled()
      expect(state).toEqual(
        expect.objectContaining({
          currentTime: 1440,
          playing: true,
          version: 3,
          status: 'playing',
        }),
      )
    })

    it('clamps negative times to zero and pauses on pause', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({ currentTime: 100, playing: true, version: 4 })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({
        ...room,
        currentTime: 0,
        playing: false,
        version: 5,
      })

      const state = await service.updateState('r1', 'u1', {
        action: 'pause',
        time: -12,
        version: 4,
      })

      expect(prisma.room.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { currentTime: 0, playing: false, version: { increment: 1 } },
        }),
      )
      expect(state.status).toBe('paused')
    })

    it('allows co-hosts to control playback', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({
        members: [makeMember('u1', 'HOST'), makeMember('u2', 'CO_HOST', 'Co-host')],
      })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({ ...room, playing: true, version: 1 })

      await expect(
        service.updateState('r1', 'u2', { action: 'play', time: 42, version: 0 }),
      ).resolves.toEqual(expect.objectContaining({ playing: true, version: 1 }))
    })

    it('rejects guests', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(
        makeRoom({ members: [makeMember('u1', 'HOST'), makeMember('u2', 'GUEST')] }),
      )

      await expect(
        service.updateState('r1', 'u2', { action: 'pause', time: 12, version: 0 }),
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects stale client versions through the conditional update', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ version: 4 }))
      prisma.room.updateMany.mockResolvedValue({ count: 0 })

      await expect(
        service.updateState('r1', 'u1', { action: 'pause', time: 12, version: 3 }),
      ).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.room.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: 'r1', version: 3 }) }),
      )
      expect(prisma.room.findUnique).not.toHaveBeenCalled()
    })

    it('allows exactly one of two concurrent controls at the same version', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({ currentTime: 10, playing: false, version: 1 })
      let persistedVersion = 1
      let persistedTime = 10
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.room.updateMany.mockImplementation(
        async (args: {
          where: { version: number }
          data: { currentTime: number; version: { increment: number } }
        }) => {
          if (args.where.version !== persistedVersion) {
            return { count: 0 }
          }
          persistedVersion += args.data.version.increment
          persistedTime = args.data.currentTime
          return { count: 1 }
        },
      )
      prisma.room.findUnique.mockImplementation(async () => ({
        ...room,
        currentTime: persistedTime,
        version: persistedVersion,
      }))

      const results = await Promise.allSettled([
        service.updateState('r1', 'u1', { action: 'pause', time: 20, version: 1 }),
        service.updateState('r1', 'u1', { action: 'pause', time: 30, version: 1 }),
      ])

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      expect(rejected).toHaveLength(1)
      expect(rejected[0].reason).toBeInstanceOf(ConflictException)
      expect(prisma.room.updateMany).toHaveBeenCalledTimes(2)
    })

    it('marks buffering as a paused persisted state with a buffering response', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({ playing: true, version: 5 })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({ ...room, playing: false, version: 6 })

      const state = await service.updateState('r1', 'u1', {
        action: 'buffering',
        time: 30,
        version: 5,
      })

      expect(prisma.room.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { currentTime: 30, playing: false, version: { increment: 1 } },
        }),
      )
      expect(state).toEqual(expect.objectContaining({ playing: false, status: 'buffering' }))
    })

    it('rejects control in a closed room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ status: 'CLOSED' }))

      await expect(
        service.updateState('r1', 'u1', { action: 'play', time: 0, version: 0 }),
      ).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects control events without a version', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)

      await expect(
        service.updateState('r1', 'u1', {
          action: 'pause',
          time: 12,
        } as UpdateRoomStateInput),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(prisma.room.findFirst).not.toHaveBeenCalled()
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })
  })

  describe('switchEpisode', () => {
    it('switches to a same-anime episode, resets time, and starts playback', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({ currentTime: 300, playing: true, version: 2 })
      const target = makeEpisode({ id: 'e2', number: 2, title: '第二话' })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.episode.findUnique.mockResolvedValue(target)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({
        ...room,
        episodeId: 'e2',
        episode: target,
        currentTime: 0,
        playing: true,
        version: 3,
      })

      const update = await service.switchEpisode('r1', 'u1', { episodeId: 'e2', version: 2 })

      expect(prisma.episode.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'e2' } }),
      )
      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: { id: 'r1', version: 2, status: 'OPEN' },
        data: { episodeId: 'e2', currentTime: 0, playing: true, version: { increment: 1 } },
      })
      expect(update.room.episode).toEqual(target)
      expect(update.state).toEqual(
        expect.objectContaining({
          episodeId: 'e2',
          currentTime: 0,
          playing: true,
          version: 3,
          status: 'playing',
        }),
      )
      expect(typeof update.serverNow).toBe('number')
    })

    it('lets co-hosts switch from a paused room and starts playback', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      const room = makeRoom({
        playing: false,
        version: 4,
        members: [makeMember('u1', 'HOST'), makeMember('u2', 'CO_HOST', 'Co-host')],
      })
      const target = makeEpisode({ id: 'e2', number: 2 })
      prisma.room.findFirst.mockResolvedValue(room)
      prisma.episode.findUnique.mockResolvedValue(target)
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue({
        ...room,
        episodeId: 'e2',
        episode: target,
        currentTime: 0,
        playing: true,
        version: 5,
      })

      const update = await service.switchEpisode('r1', 'u2', { episodeId: 'e2', version: 4 })

      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: { id: 'r1', version: 4, status: 'OPEN' },
        data: { episodeId: 'e2', currentTime: 0, playing: true, version: { increment: 1 } },
      })
      expect(update.state).toEqual(
        expect.objectContaining({ currentTime: 0, playing: true, version: 5, status: 'playing' }),
      )
    })

    it('rejects guests before reading the target episode', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(
        makeRoom({ members: [makeMember('u1', 'HOST'), makeMember('u2', 'GUEST')] }),
      )

      await expect(
        service.switchEpisode('r1', 'u2', { episodeId: 'e2', version: 0 }),
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(prisma.episode.findUnique).not.toHaveBeenCalled()
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects switching in a closed room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ status: 'CLOSED' }))

      await expect(
        service.switchEpisode('r1', 'u1', { episodeId: 'e2', version: 0 }),
      ).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.episode.findUnique).not.toHaveBeenCalled()
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects a missing target episode', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.episode.findUnique.mockResolvedValue(null)

      await expect(
        service.switchEpisode('r1', 'u1', { episodeId: 'missing', version: 0 }),
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects a target episode from another anime', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.episode.findUnique.mockResolvedValue({
        ...makeEpisode({ id: 'e2', number: 1 }),
        anime: { ...makeAnime(), id: 'a2', slug: 'other-anime' },
      })

      await expect(
        service.switchEpisode('r1', 'u1', { episodeId: 'e2', version: 0 }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('rejects stale versions through the conditional update', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ version: 4 }))
      prisma.episode.findUnique.mockResolvedValue(makeEpisode({ id: 'e2', number: 2 }))
      prisma.room.updateMany.mockResolvedValue({ count: 0 })

      await expect(
        service.switchEpisode('r1', 'u1', { episodeId: 'e2', version: 3 }),
      ).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.room.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'r1', version: 3, status: 'OPEN' } }),
      )
      expect(prisma.room.findUnique).not.toHaveBeenCalled()
    })

    it('rejects invalid versions before reading the room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)

      await expect(
        service.switchEpisode('r1', 'u1', {
          episodeId: 'e2',
          version: -1,
        } as RoomEpisodeEventInput),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(prisma.room.findFirst).not.toHaveBeenCalled()
      expect(prisma.room.updateMany).not.toHaveBeenCalled()
    })

    it('throws not found if the updated room disappears before reload', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.episode.findUnique.mockResolvedValue(makeEpisode({ id: 'e2', number: 2 }))
      prisma.room.updateMany.mockResolvedValue({ count: 1 })
      prisma.room.findUnique.mockResolvedValue(null)

      await expect(
        service.switchEpisode('r1', 'u1', { episodeId: 'e2', version: 0 }),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('messages', () => {
    it('trims and persists a message, including a sender id', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })
      prisma.roomMessage.create.mockResolvedValue(makeMessage('m1', 'hello', now))

      const message = await service.addMessage('r1', 'u1', '  hello  ')

      expect(prisma.roomMessage.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { roomId: 'r1', userId: 'u1', body: 'hello' },
        }),
      )
      expect(message.senderId).toBe('u1')
    })

    it('rejects messages longer than 200 characters', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })

      await expect(service.addMessage('r1', 'u1', 'x'.repeat(201))).rejects.toBeInstanceOf(
        BadRequestException,
      )
      expect(prisma.roomMessage.create).not.toHaveBeenCalled()
    })

    it('rejects blank messages', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })

      await expect(service.addMessage('r1', 'u1', '   ')).rejects.toBeInstanceOf(
        BadRequestException,
      )
      expect(prisma.roomMessage.create).not.toHaveBeenCalled()
    })

    it('rejects messages in a closed room', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom({ status: 'CLOSED' }))
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })

      await expect(service.addMessage('r1', 'u1', 'hello')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(prisma.roomMessage.create).not.toHaveBeenCalled()
    })

    it('rejects messages from non-members', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue(null)

      await expect(service.addMessage('r1', 'u2', 'hello')).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(prisma.roomMember.findUnique).toHaveBeenCalledWith({
        where: { roomId_userId: { roomId: 'r1', userId: 'u2' } },
        select: { userId: true },
      })
      expect(prisma.roomMessage.create).not.toHaveBeenCalled()
    })

    it('returns recent messages oldest-first and caps the limit at 100', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })
      const older = makeMessage('older', 'first', new Date(now.getTime() - 1000))
      const newer = makeMessage('newer', 'second', now)
      prisma.roomMessage.findMany.mockResolvedValue([newer, older])

      const messages = await service.listMessages('r1', 'u1', 500)

      expect(prisma.roomMessage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { roomId: 'r1' },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      )
      expect(messages.map((message) => message.id)).toEqual(['older', 'newer'])
    })

    it('enforces a minimum message limit of one', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue({ userId: 'u1' })
      prisma.roomMessage.findMany.mockResolvedValue([])

      await service.listMessages('r1', 'u1', 0)

      expect(prisma.roomMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 1 }))
    })

    it('rejects message listing for non-members', async () => {
      const prisma = createPrismaMock()
      const service = createService(prisma)
      prisma.room.findFirst.mockResolvedValue(makeRoom())
      prisma.roomMember.findUnique.mockResolvedValue(null)

      await expect(service.listMessages('r1', 'u2')).rejects.toBeInstanceOf(ForbiddenException)
      expect(prisma.roomMember.findUnique).toHaveBeenCalledWith({
        where: { roomId_userId: { roomId: 'r1', userId: 'u2' } },
        select: { userId: true },
      })
      expect(prisma.roomMessage.findMany).not.toHaveBeenCalled()
    })
  })
})
