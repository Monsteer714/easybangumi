import { z } from 'zod'
import type {
  RoomAnimeSummary,
  RoomEpisodeSummary,
  RoomMemberView,
  RoomMessageView,
  RoomPlaybackState,
  RoomSnapshot,
  RoomSummary,
  RoomUserSummary,
} from '../../src/rooms/rooms.service'
import { RoomRoleSchema, RoomStatusSchema, isoDate, responseSchema } from './common'

export const RoomUserSchema = responseSchema<RoomUserSummary>()(
  z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
  }),
)

export const RoomAnimeSchema = responseSchema<RoomAnimeSummary>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    coverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    totalEpisodes: z.number().int().nullable(),
  }),
)

export const RoomEpisodeSchema = responseSchema<RoomEpisodeSummary>()(
  z.object({
    id: z.string(),
    number: z.number(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    durationSec: z.number().int().nullable(),
    anime: RoomAnimeSchema,
  }),
)

export const RoomSummarySchema = responseSchema<RoomSummary>()(
  z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    hostId: z.string(),
    episodeId: z.string(),
    status: RoomStatusSchema,
    currentTime: z.number(),
    playing: z.boolean(),
    version: z.number().int(),
    createdAt: isoDate,
    updatedAt: isoDate,
    host: RoomUserSchema,
    episode: RoomEpisodeSchema,
    memberCount: z.number().int(),
  }),
)

export const RoomPlaybackStateSchema = responseSchema<RoomPlaybackState>()(
  z.object({
    roomId: z.string(),
    episodeId: z.string(),
    hostId: z.string(),
    currentTime: z.number(),
    playing: z.boolean(),
    version: z.number().int(),
    updatedAt: z.number(),
    status: z.enum(['playing', 'paused', 'buffering']),
  }),
)

export const RoomMemberSchema = responseSchema<RoomMemberView>()(
  z.object({
    userId: z.string(),
    role: RoomRoleSchema,
    joinedAt: isoDate,
    lastSeenAt: isoDate,
    user: RoomUserSchema,
  }),
)

export const RoomSnapshotSchema = responseSchema<RoomSnapshot>()(
  z.object({
    state: RoomPlaybackStateSchema,
    serverNow: z.number(),
    members: z.array(RoomMemberSchema),
    room: RoomSummarySchema,
  }),
)

export const RoomMessageSchema = responseSchema<RoomMessageView>()(
  z.object({
    id: z.string(),
    roomId: z.string(),
    userId: z.string(),
    senderId: z.string(),
    body: z.string(),
    createdAt: isoDate,
    user: RoomUserSchema,
  }),
)

export const RoomLeaveResultSchema = z.object({
  roomId: z.string(),
  userId: z.string(),
  left: z.literal(true),
})

export const CreateRoomInputSchema = z.object({
  episodeId: z.string(),
  name: z.string().optional(),
})

export const AddMessageInputSchema = z.object({
  body: z.string(),
})

export const ListMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

export const roomSchemas = {
  RoomUser: RoomUserSchema,
  RoomAnime: RoomAnimeSchema,
  RoomEpisode: RoomEpisodeSchema,
  RoomSummary: RoomSummarySchema,
  RoomPlaybackState: RoomPlaybackStateSchema,
  RoomMember: RoomMemberSchema,
  RoomSnapshot: RoomSnapshotSchema,
  RoomMessage: RoomMessageSchema,
  RoomLeaveResult: RoomLeaveResultSchema,
  CreateRoomInput: CreateRoomInputSchema,
  AddMessageInput: AddMessageInputSchema,
  ListMessagesQuery: ListMessagesQuerySchema,
} as const
