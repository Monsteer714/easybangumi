import type { Role } from '@prisma/client'

export interface AuthUser {
  id: string
  username: string
  name: string
  role: Role
}
