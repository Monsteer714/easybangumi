import { Injectable, Logger } from '@nestjs/common'
import { QbittorrentService, type QbittorrentTorrent } from './qbittorrent.client'

export const QB_SNAPSHOT_TTL_MS = 3_000

export interface QbSnapshot {
  torrents: QbittorrentTorrent[]
  fetchedAt: number
  stale: boolean
  error: string | null
}

/**
 * Process-local qBittorrent read model. The API and Worker are separate
 * processes, so each keeps a short-lived snapshot; callers share one qB
 * request per TTL instead of polling once per request.
 */
@Injectable()
export class QbSnapshotService {
  private readonly logger = new Logger(QbSnapshotService.name)
  private cached: QbSnapshot | null = null
  private inflight: Promise<QbSnapshot> | null = null

  constructor(private readonly qbittorrent: QbittorrentService) {}

  async getSnapshot(options: { force?: boolean } = {}): Promise<QbSnapshot> {
    if (!this.qbittorrent.isEnabled()) {
      return {
        torrents: [],
        fetchedAt: Date.now(),
        stale: true,
        error: 'qBittorrent integration is disabled',
      }
    }

    if (!options.force && this.cached && this.isFresh(this.cached.fetchedAt)) {
      return this.cached
    }
    if (this.inflight) return this.inflight

    this.inflight = this.fetchSnapshot().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private isFresh(fetchedAt: number): boolean {
    return Date.now() - fetchedAt < QB_SNAPSHOT_TTL_MS
  }

  private async fetchSnapshot(): Promise<QbSnapshot> {
    try {
      const torrents = await this.qbittorrent.listTorrents()
      const snapshot: QbSnapshot = {
        torrents,
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      }
      this.cached = snapshot
      return snapshot
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`qBittorrent snapshot unavailable: ${message}`)
      const snapshot: QbSnapshot = this.cached
        ? { ...this.cached, stale: true, error: message }
        : { torrents: [], fetchedAt: Date.now(), stale: true, error: message }
      this.cached = snapshot
      return snapshot
    }
  }
}
