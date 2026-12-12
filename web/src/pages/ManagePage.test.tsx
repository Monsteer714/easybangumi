import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { ApiDownloadSummary, ApiDownloadTask, ApiTaskList } from '../api/types'
import { ManagePage } from './ManagePage'

const api = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getAcquisitionStats: vi.fn(),
  getSystemStatus: vi.fn(),
  listFeeds: vi.fn(),
  listRssItems: vi.fn(),
  deleteTask: vi.fn(),
  pauseTask: vi.fn(),
  resumeTask: vi.fn(),
  retryTask: vi.fn(),
  createMagnet: vi.fn(),
  createFeed: vi.fn(),
  updateFeed: vi.fn(),
  deleteFeed: vi.fn(),
  syncFeeds: vi.fn(),
  getRssSyncJob: vi.fn(),
  searchBangumi: vi.fn(),
  importBangumi: vi.fn(),
  confirmMatch: vi.fn(),
  bindRssItem: vi.fn(),
  ignoreRssItem: vi.fn(),
}))

const contexts = vi.hoisted(() => ({
  auth: {
    user: { id: 'u1', name: 'Admin', role: 'ADMIN' },
    refresh: vi.fn(),
  },
  catalog: {
    items: [] as unknown[],
    apiIdFor: vi.fn(() => null),
    refresh: vi.fn(),
  },
  toast: vi.fn(),
}))

vi.mock('../api/admin', () => api)
vi.mock('../context/AuthContext', () => ({
  useAuth: () => contexts.auth,
}))
vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => contexts.catalog,
}))
vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: contexts.toast }),
}))

const SUMMARY: ApiDownloadSummary = {
  total: 0,
  downloading: 0,
  queued: 0,
  stalled: 0,
  paused: 0,
  seeding: 0,
  checking: 0,
  error: 0,
  unknown: 0,
  stale: false,
}

function task(overrides: Partial<ApiDownloadTask> = {}): ApiDownloadTask {
  return {
    id: 'task-1',
    infohash: 'a'.repeat(40),
    title: 'Test task',
    magnet: null,
    sourceUrl: null,
    animeId: null,
    episodeId: null,
    state: 'DOWNLOADING',
    progress: 0,
    speedBps: null,
    etaSec: null,
    savePath: null,
    error: null,
    fileName: null,
    matchConfidence: null,
    matchedEpisode: null,
    needsReview: false,
    matchSource: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    paused: false,
    downloadState: 'downloading',
    downloadProgress: 0,
    downloadSpeedBps: 0,
    downloadEtaSec: null,
    torrentState: 'downloading',
    downloadStale: false,
    ...overrides,
  }
}

function taskList(
  items: ApiDownloadTask[],
  downloads: Partial<ApiDownloadSummary> = {},
): ApiTaskList {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 100,
    totalPages: 1,
    downloads: { ...SUMMARY, total: items.length, ...downloads },
  }
}

function renderPage() {
  return render(
    <MemoryRouter>
      <ManagePage />
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ManagePage download task UI', () => {
  it('renders qBittorrent states, progress, and actions for every task', async () => {
    api.getAcquisitionStats.mockResolvedValue({
      total: 4,
      byState: {
        QUEUED: 0,
        SCRAPING: 0,
        DOWNLOADING: 3,
        IDENTIFYING: 0,
        TRANSCODING: 0,
        SEEDING: 0,
        READY: 0,
        FAILED: 0,
        NEEDS_REVIEW: 0,
      },
      feeds: { total: 0, active: 0 },
    })
    api.getSystemStatus.mockResolvedValue(null)
    api.listFeeds.mockResolvedValue([])
    api.listRssItems.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    })
    api.listTasks.mockResolvedValue(
      taskList(
        [
          task({ id: 'down', title: 'Downloading Task', downloadState: 'downloading', downloadProgress: 42 }),
          task({ id: 'queue', title: 'Queued Task', downloadState: 'queued', torrentState: 'queuedDL' }),
          task({ id: 'stall', title: 'Blocked Task', downloadState: 'stalled', torrentState: 'stalledDL', downloadProgress: 20 }),
          task({ id: 'pause', title: 'Paused Task', downloadState: 'paused', torrentState: 'stoppedDL', paused: true, downloadProgress: 80 }),
        ],
        { total: 4, downloading: 1, queued: 1, stalled: 1, paused: 1 },
      ),
    )

    renderPage()

    expect(await screen.findByText('Downloading Task')).toBeInTheDocument()
    expect(screen.getByText('下载中')).toBeInTheDocument()
    expect(screen.getByText('等待下载')).toBeInTheDocument()
    expect(screen.getByText('下载阻塞')).toBeInTheDocument()
    expect(screen.getByText('已暂停')).toBeInTheDocument()
    expect(screen.getByText('42%')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '删除任务' })).toHaveLength(4)
    expect(screen.getAllByRole('button', { name: '暂停任务' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: '继续任务' })).toHaveLength(1)
  })

  it('keeps pipeline labels when the task also has a qB torrent', async () => {
    api.getAcquisitionStats.mockResolvedValue({
      total: 3,
      byState: {
        QUEUED: 0,
        SCRAPING: 0,
        DOWNLOADING: 0,
        IDENTIFYING: 0,
        TRANSCODING: 1,
        SEEDING: 0,
        READY: 1,
        FAILED: 1,
        NEEDS_REVIEW: 0,
      },
      feeds: { total: 0, active: 0 },
    })
    api.getSystemStatus.mockResolvedValue(null)
    api.listFeeds.mockResolvedValue([])
    api.listRssItems.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    })
    api.listTasks.mockResolvedValue(
      taskList([
        task({
          id: 'transcode',
          title: 'Transcoding Task',
          state: 'TRANSCODING',
          downloadState: 'seeding',
          torrentState: 'uploading',
        }),
        task({
          id: 'failed',
          title: 'Failed Task',
          state: 'FAILED',
          error: 'ffmpeg failed',
          downloadState: 'downloading',
          torrentState: 'downloading',
        }),
        task({
          id: 'ready',
          title: 'Ready Task',
          state: 'READY',
          downloadState: 'seeding',
          torrentState: 'uploading',
        }),
      ]),
    )

    renderPage()

    expect(await screen.findByText('Transcoding Task')).toBeInTheDocument()
    expect(screen.getByText('转码中')).toBeInTheDocument()
    expect(screen.getByText('失败')).toBeInTheDocument()
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.queryByText('做种中')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '删除任务' })).toHaveLength(3)
    expect(screen.queryAllByRole('button', { name: '暂停任务' })).toHaveLength(0)
  })

  it('deletes an active task and shows the promoted queued task', async () => {
    api.getAcquisitionStats.mockResolvedValue({
      total: 2,
      byState: {
        QUEUED: 0,
        SCRAPING: 0,
        DOWNLOADING: 2,
        IDENTIFYING: 0,
        TRANSCODING: 0,
        SEEDING: 0,
        READY: 0,
        FAILED: 0,
        NEEDS_REVIEW: 0,
      },
      feeds: { total: 0, active: 0 },
    })
    api.getSystemStatus.mockResolvedValue(null)
    api.listFeeds.mockResolvedValue([])
    api.listRssItems.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    })
    api.deleteTask.mockResolvedValue({ id: 'active', deleted: true })
    api.listTasks
      .mockResolvedValueOnce(
        taskList(
          [
            task({ id: 'active', title: 'Active Task', downloadState: 'downloading', downloadProgress: 40 }),
            task({ id: 'waiting', title: 'Waiting Task', downloadState: 'queued', torrentState: 'queuedDL' }),
          ],
          { total: 2, downloading: 1, queued: 1 },
        ),
      )
      .mockResolvedValue(
        taskList(
          [
            task({
              id: 'waiting',
              title: 'Waiting Task',
              downloadState: 'downloading',
              torrentState: 'downloading',
              downloadProgress: 10,
            }),
          ],
          { total: 1, downloading: 1, queued: 0 },
        ),
      )

    renderPage()
    const activeRow = (await screen.findByText('Active Task')).closest('.task-row')
    expect(activeRow).not.toBeNull()
    await userEvent.click(
      within(activeRow as HTMLElement).getByRole('button', { name: '删除任务' }),
    )

    const dialogTitle = await screen.findByText('删除下载任务')
    const dialog = dialogTitle.closest('.modal')
    if (!dialog) throw new Error('delete dialog did not open')
    await userEvent.click(
      within(dialog as HTMLElement).getByRole('button', { name: '删除任务' }),
    )

    expect(api.deleteTask).toHaveBeenCalledWith('active')
    expect(await screen.findByText('1 下载 / 0 等待')).toBeInTheDocument()
    const waitingRow = screen.getByText('Waiting Task').closest('.task-row')
    expect(waitingRow).not.toBeNull()
    expect(within(waitingRow as HTMLElement).getByText('下载中')).toBeInTheDocument()
    expect(screen.queryByText('Active Task')).not.toBeInTheDocument()
  })
})
