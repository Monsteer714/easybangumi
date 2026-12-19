import { z } from 'zod'

export const CreateRoomSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80).optional(),
})

export type CreateRoomInput = z.infer<typeof CreateRoomSchema>

export const UpdateRoomStateSchema = z.object({
  action: z.enum(['play', 'pause', 'seek', 'buffering']),
  time: z.number().finite().nonnegative(),
  version: z.number().int().nonnegative(),
})

export type UpdateRoomStateInput = z.infer<typeof UpdateRoomStateSchema>

export const AddMessageSchema = z.object({
  body: z.string().trim().min(1).max(200),
})

export type AddMessageInput = z.infer<typeof AddMessageSchema>

export const ListMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export type ListMessagesQueryInput = z.infer<typeof ListMessagesQuerySchema>

export const RoomJoinEventSchema = z.object({
  roomId: z.string().trim().min(1).max(64),
})

export const RoomLeaveEventSchema = z
  .object({
    roomId: z.string().trim().min(1).max(64).optional(),
  })
  .default({})

export const RoomControlEventSchema = UpdateRoomStateSchema

export const RoomEpisodeEventSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  version: z.number().int().nonnegative(),
})

export type RoomEpisodeEventInput = z.infer<typeof RoomEpisodeEventSchema>

export const RoomChatEventSchema = z.object({
  text: z.string().trim().min(1).max(200),
})

export const RoomPingEventSchema = z
  .object({
    t0: z.number().finite().nonnegative().optional(),
  })
  .default({})
