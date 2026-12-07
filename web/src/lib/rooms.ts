import type { ApiRoomMember, ApiRoomSummary } from '../api/types'
import type { RoomParticipant, WatchRoom } from '../types'
import { initialRooms } from '../data/mock'
import { DEMO_MODE } from './runtime'
import { readStorage, writeStorage } from './storage'
import { roomUserColor } from './room-colors'

const ROOM_KEY = 'fanyu.rooms.v1'

function toParticipant(name: string): RoomParticipant {
  return { name, color: roomUserColor(name) }
}

/**
 * Maps an API room summary into the local room view model used by RoomCard.
 * Member colors are derived from names so every response renders the same
 * avatars; the API only exposes the host on list responses.
 */
export function mapApiRoomSummary(room: ApiRoomSummary, members: ApiRoomMember[] = []): WatchRoom {
  const host = toParticipant(room.host.name || room.host.username)
  const participants = new Map<string, RoomParticipant>([[host.name, host]])
  for (const member of members) {
    const name = member.user.name || member.user.username
    if (!participants.has(name)) participants.set(name, toParticipant(name))
  }
  const startedAt = Date.parse(room.createdAt)

  return {
    id: room.id,
    name: room.name,
    animeSlug: room.episode.anime.slug,
    episode: room.episode.number,
    host,
    participants: [...participants.values()],
    code: room.code,
    startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
    tag: room.status === 'OPEN' ? '公开放映' : '已散场',
    custom: false,
    memberCount: room.memberCount,
  }
}

export function customRooms(): WatchRoom[] {
  return readStorage<WatchRoom[]>(ROOM_KEY, [])
}

export function allRooms(): WatchRoom[] {
  return [...customRooms(), ...(DEMO_MODE ? initialRooms : [])]
}

export function getRoom(id: string | undefined): WatchRoom | undefined {
  if (!id) return undefined
  return allRooms().find((room) => room.id === id)
}

export function saveRoom(room: WatchRoom): void {
  const list = customRooms().filter((item) => item.id !== room.id)
  writeStorage(ROOM_KEY, [room, ...list])
}

export function makeRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 4; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return `EBG-${code}`
}
