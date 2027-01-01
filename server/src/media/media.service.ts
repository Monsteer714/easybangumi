import { BadRequestException, Injectable } from '@nestjs/common'
import { MediaState, Prisma, type MediaSource } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'

export const MAX_MEDIA_ERROR_LENGTH = 2_000

export interface ReadyMediaFields {
  hlsPath?: string | null
  directPath?: string | null
  width?: number | null
  height?: number | null
  bitrateKbps?: number | null
  sizeBytes?: bigint | null
  subtitleTracks?: Prisma.InputJsonValue | null
}

function describeError(reason: unknown): string {
  if (reason instanceof Error) return reason.message || reason.name
  if (typeof reason === 'string') return reason
  if (typeof reason === 'object' && reason !== null) {
    try {
      return JSON.stringify(reason) ?? String(reason)
    } catch {
      return String(reason)
    }
  }
  return String(reason)
}

@Injectable()
export class MediaService {
  constructor(private readonly prisma: PrismaService) {}

  getSource(episodeId: string): Promise<MediaSource | null> {
    return this.prisma.mediaSource.findUnique({ where: { episodeId } })
  }

  markProcessing(episodeId: string): Promise<MediaSource> {
    return this.prisma.mediaSource.upsert({
      where: { episodeId },
      create: { episodeId, state: MediaState.PROCESSING },
      update: {
        state: MediaState.PROCESSING,
        error: null,
      },
    })
  }

  async markReady(episodeId: string, fields: ReadyMediaFields): Promise<MediaSource> {
    const metadata = {
      hlsPath: fields.hlsPath ?? null,
      directPath: fields.directPath ?? null,
      width: fields.width ?? null,
      height: fields.height ?? null,
      bitrateKbps: fields.bitrateKbps ?? null,
      sizeBytes: fields.sizeBytes ?? null,
      subtitleTracks: fields.subtitleTracks ?? Prisma.JsonNull,
      error: null,
    }
    const playable = Boolean(metadata.hlsPath || metadata.directPath)
    const existing = await this.prisma.mediaSource.findUnique({
      where: { episodeId },
      select: { readyAt: true },
    })
    // readyAt records the first playable publication and survives retries.
    const readyAt = existing?.readyAt ?? (playable ? new Date() : null)
    return this.prisma.mediaSource.upsert({
      where: { episodeId },
      create: { episodeId, state: MediaState.READY, readyAt, ...metadata },
      update: { state: MediaState.READY, readyAt, ...metadata },
    })
  }

  async markFailed(episodeId: string, reason: unknown): Promise<MediaSource> {
    const message =
      describeError(reason).slice(0, MAX_MEDIA_ERROR_LENGTH) || 'Media processing failed'
    const existing = await this.prisma.mediaSource.findUnique({ where: { episodeId } })
    if (existing && (existing.hlsPath || existing.directPath)) {
      // A failed retry must not take previously playable media offline. Keep
      // the published paths and restore the READY state.
      return this.prisma.mediaSource.update({
        where: { episodeId },
        data: {
          state: MediaState.READY,
          error: message,
          ...(existing.readyAt ? {} : { readyAt: new Date() }),
        },
      })
    }

    return this.prisma.mediaSource.upsert({
      where: { episodeId },
      create: { episodeId, state: MediaState.FAILED, error: message },
      update: {
        state: MediaState.FAILED,
        hlsPath: null,
        directPath: null,
        width: null,
        height: null,
        bitrateKbps: null,
        sizeBytes: null,
        subtitleTracks: Prisma.JsonNull,
        error: message,
      },
    })
  }

  mediaUrl(relativePath: string): string {
    if (relativePath.includes('\0')) throw new BadRequestException('Unsafe media path')
    const normalized = relativePath.replace(/\\/g, '/')
    if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
      throw new BadRequestException('Unsafe media path')
    }
    const segments = normalized.split('/')
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new BadRequestException('Unsafe media path')
    }
    return `/media/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`
  }
}
