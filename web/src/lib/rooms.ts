import type { WatchRoom } from '../types'
import { initialRooms } from '../data/mock'
import { DEMO_MODE } from './runtime'
import { readStorage, writeStorage } from './storage'

const ROOM_KEY = 'fanyu.rooms.v1'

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
