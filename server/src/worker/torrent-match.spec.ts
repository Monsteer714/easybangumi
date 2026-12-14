import { describe, expect, it } from 'vitest'
import type { QbittorrentTorrent } from '../acquisitions/qbittorrent.client'
import {
  isTaskTorrent,
  selectTaskTorrent,
  taskIdFromTorrent,
  taskTorrentTag,
} from './torrent-match'

function torrent(overrides: Partial<QbittorrentTorrent> = {}): QbittorrentTorrent {
  return {
    hash: 'a'.repeat(40),
    name: 'release.mkv',
    state: 'uploading',
    category: 'easybangumi',
    save_path: '/downloads',
    progress: 1,
    size: 1,
    downloaded: 1,
    uploaded: 0,
    dlspeed: 0,
    upspeed: 0,
    eta: 0,
    ratio: 0,
    num_seeds: 0,
    num_leechs: 0,
    added_on: 1,
    completion_on: 1,
    ...overrides,
  }
}

describe('task torrent matching', () => {
  it('selects the tagged torrent instead of a newer unrelated torrent', () => {
    const tagged = torrent({
      hash: 'b'.repeat(40),
      added_on: 10,
      tags: 'other, easybangumi:task-1',
    })
    const unrelated = torrent({ hash: 'c'.repeat(40), added_on: 20, tags: 'other' })

    expect(isTaskTorrent(tagged, 'task-1')).toBe(true)
    expect(isTaskTorrent(unrelated, 'task-1')).toBe(false)
    expect(selectTaskTorrent([unrelated, tagged], 'task-1')).toBe(tagged)
  })

  it('does not fall back to an untagged torrent', () => {
    const unrelated = torrent({ added_on: 20, tags: '' })
    expect(selectTaskTorrent([unrelated], 'task-1')).toBeNull()
  })

  it('uses a task-scoped tag', () => {
    expect(taskTorrentTag('task-1')).toBe('easybangumi:task-1')
  })

  it('extracts the owning task id from the tag', () => {
    expect(taskIdFromTorrent(torrent({ tags: 'other, easybangumi:task-1' }))).toBe('task-1')
    expect(taskIdFromTorrent(torrent({ tags: 'other' }))).toBeNull()
  })
})
