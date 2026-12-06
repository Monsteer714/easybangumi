import type { QbittorrentTorrent } from '../acquisitions/qbittorrent.client'

/**
 * qBittorrent tags are client-created and survive a worker restart. Tagging
 * every task-owned torrent prevents a hashless RSS/HTTP task from adopting an
 * unrelated torrent that happened to be added around the same time.
 */
export function taskTorrentTag(taskId: string): string {
  return `easybangumi:${taskId}`
}

export function isTaskTorrent(torrent: QbittorrentTorrent, taskId: string): boolean {
  const tags = (torrent.tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
  return tags.includes(taskTorrentTag(taskId))
}

export function selectTaskTorrent(
  torrents: QbittorrentTorrent[],
  taskId: string,
): QbittorrentTorrent | null {
  return (
    torrents
      .filter((torrent) => isTaskTorrent(torrent, taskId))
      .sort((left, right) => right.added_on - left.added_on)[0] ?? null
  )
}

export function taskIdFromTorrent(torrent: QbittorrentTorrent): string | null {
  const tag = (torrent.tags ?? '')
    .split(',')
    .map((value) => value.trim())
    .find((value) => value.startsWith('easybangumi:'))
  return tag ? tag.slice('easybangumi:'.length) : null
}
