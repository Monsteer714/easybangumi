import { ConflictException, ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { AuthService } from '../auth/auth.service'
import type { AuthUser } from '../common/auth-user'
import { RoomsGateway } from './rooms.gateway'
import { RoomsService, type RoomSnapshot } from './rooms.service'

type GatewaySocket = Parameters<RoomsGateway['handleConnection']>[0]
type GatewayServer = RoomsGateway['server']

const user: AuthUser = {
  id: 'u1',
  username: 'host',
  name: 'Host',
  role: 'MEMBER',
}

function createSocket(cookie?: string) {
  return {
    data: {} as { user?: AuthUser; sessionToken?: string; roomId?: string },
    handshake: { headers: { cookie } },
    emit: vi.fn(),
    disconnect: vi.fn(),
    join: vi.fn().mockResolvedValue(undefined),
    leave: vi.fn().mockResolvedValue(undefined),
  }
}

function createServer() {
  const emit = vi.fn()
  const to = vi.fn(() => ({ emit }))
  return {
    server: { to } as unknown as GatewayServer,
    emit,
    to,
  }
}

function createRoomsMock() {
  return {
    get: vi.fn(),
    join: vi.fn(),
    leave: vi.fn(),
    updateState: vi.fn(),
    switchEpisode: vi.fn(),
    addMessage: vi.fn(),
  }
}

function createGateway(
  rooms: ReturnType<typeof createRoomsMock>,
  validateSession: ReturnType<typeof vi.fn>,
) {
  const auth = { validateSession } as unknown as AuthService
  return new RoomsGateway(rooms as unknown as RoomsService, auth)
}

function makeSnapshot(): RoomSnapshot {
  return {
    state: {
      roomId: 'r1',
      episodeId: 'e1',
      hostId: 'u1',
      currentTime: 12,
      playing: true,
      version: 1,
      updatedAt: 1000,
      status: 'playing',
    },
    serverNow: 1000,
    members: [
      {
        userId: 'u1',
        role: 'HOST',
        joinedAt: new Date(0),
        lastSeenAt: new Date(0),
        user: { id: 'u1', username: 'host', name: 'Host' },
      },
    ],
    room: {
      id: 'r1',
      code: 'EBG-ABCD',
      name: 'Room',
      hostId: 'u1',
      episodeId: 'e1',
      status: 'OPEN',
      currentTime: 12,
      playing: true,
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      host: { id: 'u1', username: 'host', name: 'Host' },
      episode: {
        id: 'e1',
        number: 1,
        title: null,
        titleJa: null,
        durationSec: 1440,
        anime: {
          id: 'a1',
          slug: 'anime',
          titleCn: 'Anime',
          titleJa: 'Anime',
          coverPath: null,
          year: 2026,
          totalEpisodes: 12,
        },
      },
      memberCount: 1,
    },
  }
}

describe('RoomsGateway', () => {
  it('authenticates the handshake from the session cookie', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket('theme=dark; eb_session=token%2Fvalue')

    await gateway.handleConnection(client as unknown as GatewaySocket)

    expect(validateSession).toHaveBeenCalledWith('token/value')
    expect(client.data.user).toEqual(user)
    expect(client.data.sessionToken).toBe('token/value')
    expect(client.disconnect).not.toHaveBeenCalled()
  })

  it('disconnects an unauthorized handshake', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(null)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket('eb_session=expired')

    await gateway.handleConnection(client as unknown as GatewaySocket)

    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    )
    expect(client.disconnect).toHaveBeenCalledWith(true)
  })

  it('joins the socket room, sends a snapshot, and broadcasts presence', async () => {
    const rooms = createRoomsMock()
    const gateway = createGateway(rooms, vi.fn())
    const { server, emit, to } = createServer()
    gateway.server = server
    const snapshot = makeSnapshot()
    rooms.join.mockResolvedValue(snapshot)
    const client = createSocket()
    client.data.user = user

    const result = await gateway.onJoin(client as unknown as GatewaySocket, { roomId: 'EBG-ABCD' })

    expect(rooms.join).toHaveBeenCalledWith('EBG-ABCD', 'u1')
    expect(client.join).toHaveBeenCalledWith('r1')
    expect(client.data.roomId).toBe('r1')
    expect(client.emit).toHaveBeenCalledWith('room:snapshot', snapshot)
    expect(to).toHaveBeenCalledWith('r1')
    expect(emit).toHaveBeenCalledWith('room:presence', {
      roomId: 'r1',
      members: snapshot.members,
    })
    expect(result).toBe(snapshot)
  })

  it('broadcasts authoritative state after an allowed control', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const { server, emit } = createServer()
    gateway.server = server
    const state = makeSnapshot().state
    rooms.updateState.mockResolvedValue(state)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    const result = await gateway.onControl(client as unknown as GatewaySocket, {
      action: 'pause',
      time: 30,
      version: 1,
    })

    expect(validateSession).toHaveBeenCalledWith('session-token')
    expect(rooms.updateState).toHaveBeenCalledWith('r1', 'u1', {
      action: 'pause',
      time: 30,
      version: 1,
    })
    expect(emit).toHaveBeenCalledWith('room:state', {
      state,
      serverNow: expect.any(Number),
    })
    expect(result).toEqual({ state, serverNow: expect.any(Number) })
  })

  it('rejects control without a version before updating state', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    const result = await gateway.onControl(client as unknown as GatewaySocket, {
      action: 'pause',
      time: 30,
    })

    expect(result).toBeUndefined()
    expect(rooms.updateState).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'BAD_PAYLOAD' }),
    )
  })

  it('rejects control after the session is invalidated', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValueOnce(user).mockResolvedValueOnce(null)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket('eb_session=revoked-token')

    await gateway.handleConnection(client as unknown as GatewaySocket)
    expect(client.data.sessionToken).toBe('revoked-token')

    const result = await gateway.onControl(client as unknown as GatewaySocket, {
      action: 'pause',
      time: 30,
      version: 1,
    })

    expect(validateSession).toHaveBeenLastCalledWith('revoked-token')
    expect(result).toBeUndefined()
    expect(rooms.updateState).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    )
    expect(client.disconnect).toHaveBeenCalledWith(true)
  })

  it('emits room:error instead of state when a guest controls playback', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const { emit } = createServer()
    rooms.updateState.mockRejectedValue(
      new ForbiddenException('Only the host or co-host can control playback'),
    )
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    const result = await gateway.onControl(client as unknown as GatewaySocket, {
      action: 'play',
      time: 1,
      version: 0,
    })

    expect(result).toBeUndefined()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'FORBIDDEN' }),
    )
    expect(emit).not.toHaveBeenCalledWith('room:state', expect.anything())
  })

  it('broadcasts room:episode after an allowed episode switch', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const { server, emit, to } = createServer()
    gateway.server = server
    const snapshot = makeSnapshot()
    const update = {
      room: { ...snapshot.room, episodeId: 'e2' },
      state: { ...snapshot.state, episodeId: 'e2', currentTime: 0, version: 2 },
      serverNow: 2000,
    }
    rooms.switchEpisode.mockResolvedValue(update)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    const result = await gateway.onEpisode(client as unknown as GatewaySocket, {
      episodeId: 'e2',
      version: 1,
    })

    expect(validateSession).toHaveBeenCalledWith('session-token')
    expect(rooms.switchEpisode).toHaveBeenCalledWith('r1', 'u1', {
      episodeId: 'e2',
      version: 1,
    })
    expect(to).toHaveBeenCalledWith('r1')
    expect(emit).toHaveBeenCalledWith('room:episode', update)
    expect(result).toEqual(update)
  })

  it('rejects room:episode without a joined room', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'

    const result = await gateway.onEpisode(client as unknown as GatewaySocket, {
      episodeId: 'e2',
      version: 1,
    })

    expect(result).toBeUndefined()
    expect(rooms.switchEpisode).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'NOT_IN_ROOM' }),
    )
  })

  it('rejects invalid room:episode payloads before switching', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    const result = await gateway.onEpisode(client as unknown as GatewaySocket, {
      episodeId: 'e2',
    })

    expect(result).toBeUndefined()
    expect(rooms.switchEpisode).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'BAD_PAYLOAD' }),
    )
  })

  it('rejects room:episode after the session is invalidated', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValueOnce(user).mockResolvedValueOnce(null)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket('eb_session=revoked-token')

    await gateway.handleConnection(client as unknown as GatewaySocket)
    const result = await gateway.onEpisode(client as unknown as GatewaySocket, {
      episodeId: 'e2',
      version: 1,
    })

    expect(result).toBeUndefined()
    expect(rooms.switchEpisode).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    )
    expect(client.disconnect).toHaveBeenCalledWith(true)
  })

  it('maps episode switch permission and version conflicts to room:error', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const { server, emit } = createServer()
    gateway.server = server
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    rooms.switchEpisode.mockRejectedValueOnce(
      new ForbiddenException('Only the host or co-host can switch episodes'),
    )
    await gateway.onEpisode(client as unknown as GatewaySocket, { episodeId: 'e2', version: 1 })
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'FORBIDDEN' }),
    )

    rooms.switchEpisode.mockRejectedValueOnce(new ConflictException('Room state version mismatch'))
    await gateway.onEpisode(client as unknown as GatewaySocket, { episodeId: 'e2', version: 1 })
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'CONFLICT' }),
    )
    expect(emit).not.toHaveBeenCalledWith('room:episode', expect.anything())
  })

  it('rejects chat over 200 characters before persisting', async () => {
    const rooms = createRoomsMock()
    const validateSession = vi.fn().mockResolvedValue(user)
    const gateway = createGateway(rooms, validateSession)
    const client = createSocket()
    client.data.user = user
    client.data.sessionToken = 'session-token'
    client.data.roomId = 'r1'

    await gateway.onChat(client as unknown as GatewaySocket, { text: 'x'.repeat(201) })

    expect(rooms.addMessage).not.toHaveBeenCalled()
    expect(client.emit).toHaveBeenCalledWith(
      'room:error',
      expect.objectContaining({ code: 'BAD_PAYLOAD' }),
    )
  })

  it('answers pings through both room:pong and the ack return value', () => {
    const rooms = createRoomsMock()
    const gateway = createGateway(rooms, vi.fn())
    const client = createSocket()

    const ack = gateway.onPing(client as unknown as GatewaySocket, { t0: 123 })

    expect(typeof ack.serverNow).toBe('number')
    expect(client.emit).toHaveBeenCalledWith('room:pong', {
      t0: 123,
      serverNow: ack.serverNow,
    })
  })
})
