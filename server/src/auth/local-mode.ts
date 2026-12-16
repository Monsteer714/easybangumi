import {
  ForbiddenException,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common'
import type { AppMode } from '../common/env'
import { env } from '../common/env'

export const LOCAL_ADMIN_USERNAME = 'admin'
export const LOCAL_ADMIN_PASSWORD = 'admin'

export const LOCAL_MODE_DISABLED_MESSAGES = {
  registration: 'Registration is disabled in local mode',
  inviteCreation: 'Invite creation is disabled in local mode',
  passwordChange: 'Password change is disabled in local mode',
} as const

const LOCAL_DISABLED_MESSAGE_METADATA = 'easybangumi:local-mode-disabled-message'

export interface AuthConfig {
  mode: AppMode
  registrationEnabled: boolean
  inviteCreationEnabled: boolean
  passwordChangeEnabled: boolean
}

export function isLocalMode(): boolean {
  return env.APP_MODE === 'local'
}

export function getAuthConfig(): AuthConfig {
  const local = isLocalMode()
  return {
    mode: env.APP_MODE,
    registrationEnabled: !local,
    inviteCreationEnabled: !local,
    passwordChangeEnabled: !local,
  }
}

export function assertFeatureEnabled(message: string): void {
  if (isLocalMode()) {
    throw new ForbiddenException(message)
  }
}

export const DisabledInLocalMode = (message: string) =>
  SetMetadata(LOCAL_DISABLED_MESSAGE_METADATA, message)

@Injectable()
export class LocalModeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!isLocalMode()) return true
    const configured: unknown = Reflect.getMetadata(
      LOCAL_DISABLED_MESSAGE_METADATA,
      context.getHandler(),
    )
    const message =
      typeof configured === 'string' && configured.length > 0
        ? configured
        : 'This action is disabled in local mode'
    throw new ForbiddenException(message)
  }
}
