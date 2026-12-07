import { apiFetch } from './client'
import type {
  ApiCreateRoomInput,
  ApiRoomMessage,
  ApiRoomSnapshot,
  ApiRoomSummary,
} from './types'

export function listRooms(signal?: AbortSignal): Promise<ApiRoomSummary[]> {
  return apiFetch<ApiRoomSummary[]>('/rooms', { signal })
}

export function getRoom(roomIdOrCode: string, signal?: AbortSignal): Promise<ApiRoomSnapshot> {
  return apiFetch<ApiRoomSnapshot>(`/rooms/${encodeURIComponent(roomIdOrCode)}`, { signal })
}

export function createRoom(
  input: ApiCreateRoomInput,
  signal?: AbortSignal,
): Promise<ApiRoomSnapshot> {
  return apiFetch<ApiRoomSnapshot>('/rooms', { method: 'POST', json: input, signal })
}

export function joinRoom(roomId: string, signal?: AbortSignal): Promise<ApiRoomSnapshot> {
  return apiFetch<ApiRoomSnapshot>(`/rooms/${encodeURIComponent(roomId)}/join`, {
    method: 'POST',
    signal,
  })
}

export function leaveRoom(roomId: string, signal?: AbortSignal): Promise<unknown> {
  return apiFetch<unknown>(`/rooms/${encodeURIComponent(roomId)}/leave`, {
    method: 'POST',
    signal,
  })
}

export function closeRoom(roomId: string, signal?: AbortSignal): Promise<ApiRoomSnapshot> {
  return apiFetch<ApiRoomSnapshot>(`/rooms/${encodeURIComponent(roomId)}/close`, {
    method: 'POST',
    signal,
  })
}

export function listRoomMessages(
  roomId: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<ApiRoomMessage[]> {
  return apiFetch<ApiRoomMessage[]>(`/rooms/${encodeURIComponent(roomId)}/messages`, {
    query: { limit },
    signal,
  })
}

export function sendRoomMessage(
  roomId: string,
  body: string,
  signal?: AbortSignal,
): Promise<ApiRoomMessage> {
  return apiFetch<ApiRoomMessage>(`/rooms/${encodeURIComponent(roomId)}/messages`, {
    method: 'POST',
    json: { body },
    signal,
  })
}
