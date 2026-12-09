import { z } from 'zod'

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('easybangumi-api'),
  time: z.string(),
})

export const healthSchemas = {
  HealthResponse: HealthResponseSchema,
} as const
