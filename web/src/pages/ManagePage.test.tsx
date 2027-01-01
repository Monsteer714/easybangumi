import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type {
  ApiBatchTaskResult,
  ApiBatchTaskResultSet,
  ApiBatchTasksInput,
  ApiDownloadSummary,
  ApiDownloadTask,
  ApiTaskList,
} from '../api/types'
import { ManagePage } from './ManagePage'
import { makeRssFeed } from '../test/factories'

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
  batchTaskAction: vi.fn(),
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
  runtime: { demoMode: false },
}))

vi.mock('../lib/runtime', () => ({
  get DEMO_MODE() {
    return contexts.runtime.demoMode
  },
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

function primeApi(items: ApiDownloadTask[]) {
  api.listTasks.mockReset()
  api.batchTaskAction.mockReset()
  api.getAcquisitionStats.mockResolvedValue({
    total: items.length,
    byState: {
      QUEUED: 0,
      SCRAPING: 0,
      DOWNLOADING: 0,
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
  api.listTasks.mockResolvedValue(taskList(items))
}

function batchResult(
  action: ApiBatchTaskResultSet['action'],
  ids: string[],
  failures: Record<string, string> = {},
): ApiBatchTaskResultSet {
  const results: ApiBatchTaskResult[] = ids.map((id) => {
    if (failures[id]) {
      return { id, action, ok: false, code: 'QB_FAILED', message: failures[id] }
    }
    if (action === 'delete') return { id, action, ok: true, deleted: true }
    if (action === 'pause') return { id, action, ok: true, paused: true }
    if (action === 'resume') return { id, action, ok: true, paused: false }
    return { id, action, ok: true, state: 'QUEUED' }
  })
  const failed = results.filter((result) => !result.ok).length
  return {
    action,
    requested: ids.length,
    succeeded: ids.length - failed,
    failed,
    results,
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
  vi.restoreAllMocks()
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
          task({
            id: 'down',
            title: 'Downloading Task',
            downloadState: 'downloading',
            downloadProgress: 42,
          }),
          task({
            id: 'queue',
            title: 'Queued Task',
            downloadState: 'queued',
            torrentState: 'queuedDL',
          }),
          task({
            id: 'stall',
            title: 'Blocked Task',
            downloadState: 'stalled',
            torrentState: 'stalledDL',
            downloadProgress: 20,
          }),
          task({
            id: 'pause',
            title: 'Paused Task',
            downloadState: 'paused',
            torrentState: 'stoppedDL',
            paused: true,
            downloadProgress: 80,
          }),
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

  it('separates unfinished tasks from ingested tasks', async () => {
    api.getAcquisitionStats.mockResolvedValue({
      total: 4,
      byState: {
        QUEUED: 0,
        SCRAPING: 0,
        DOWNLOADING: 1,
        IDENTIFYING: 0,
        TRANSCODING: 1,
        SEEDING: 1,
        READY: 1,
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
      taskList([
        task({ id: 'down', title: 'Downloading Task' }),
        task({
          id: 'transcode',
          title: 'Transcoding Task',
          state: 'TRANSCODING',
          downloadState: null,
          torrentState: null,
        }),
        task({
          id: 'ready',
          title: 'Ready Task',
          state: 'READY',
          downloadState: null,
          torrentState: null,
        }),
        task({
          id: 'seed',
          title: 'Seeding Task',
          state: 'SEEDING',
          downloadState: 'seeding',
          torrentState: 'uploading',
        }),
      ]),
    )

    renderPage()

    expect(await screen.findByText('Downloading Task')).toBeInTheDocument()
    expect(screen.getByText('Transcoding Task')).toBeInTheDocument()
    expect(screen.queryByText('Ready Task')).not.toBeInTheDocument()
    expect(screen.queryByText('Seeding Task')).not.toBeInTheDocument()
    const pendingButton = screen.getByRole('button', { name: /未完成/ })
    const ingestedButton = screen.getByRole('button', { name: /已入库/ })
    expect(pendingButton).toHaveAttribute('aria-pressed', 'true')
    expect(pendingButton).toHaveTextContent('2')
    expect(ingestedButton).toHaveTextContent('2')

    await userEvent.click(ingestedButton)

    expect(screen.getByText('Ready Task')).toBeInTheDocument()
    expect(screen.getByText('Seeding Task')).toBeInTheDocument()
    expect(screen.queryByText('Downloading Task')).not.toBeInTheDocument()
    expect(screen.queryByText('Transcoding Task')).not.toBeInTheDocument()
    expect(ingestedButton).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows an empty state when the selected queue section is empty', async () => {
    api.getAcquisitionStats.mockResolvedValue({
      total: 1,
      byState: {
        QUEUED: 0,
        SCRAPING: 0,
        DOWNLOADING: 0,
        IDENTIFYING: 0,
        TRANSCODING: 0,
        SEEDING: 0,
        READY: 1,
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
      taskList([
        task({
          id: 'ready',
          title: 'Ready Task',
          state: 'READY',
          downloadState: null,
          torrentState: null,
        }),
      ]),
    )

    renderPage()

    expect(await screen.findByText('暂无未完成任务')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /已入库/ }))
    expect(screen.getByText('Ready Task')).toBeInTheDocument()
    expect(screen.queryByText('暂无未完成任务')).not.toBeInTheDocument()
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
    expect(screen.queryByText('已完成')).not.toBeInTheDocument()
    expect(screen.queryByText('做种中')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '删除任务' })).toHaveLength(2)
    expect(screen.queryAllByRole('button', { name: '暂停任务' })).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: /已入库/ }))

    expect(screen.getByText('Ready Task')).toBeInTheDocument()
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.queryByText('做种中')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '删除任务' })).toHaveLength(1)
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
            task({
              id: 'active',
              title: 'Active Task',
              downloadState: 'downloading',
              downloadProgress: 40,
            }),
            task({
              id: 'waiting',
              title: 'Waiting Task',
              downloadState: 'queued',
              torrentState: 'queuedDL',
            }),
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
    await userEvent.click(within(dialog as HTMLElement).getByRole('button', { name: '删除任务' }))

    expect(api.deleteTask).toHaveBeenCalledWith('active')
    expect(await screen.findByText('1 下载 / 0 等待')).toBeInTheDocument()
    const waitingRow = screen.getByText('Waiting Task').closest('.task-row')
    expect(waitingRow).not.toBeNull()
    expect(within(waitingRow as HTMLElement).getByText('下载中')).toBeInTheDocument()
    expect(screen.queryByText('Active Task')).not.toBeInTheDocument()
  })
})

function makePageTasks(count: number, overrides: Partial<ApiDownloadTask> = {}): ApiDownloadTask[] {
  return Array.from({ length: count }, (_, index) =>
    task({
      id: `page-${index + 1}`,
      title: `Page Task ${index + 1}`,
      ...overrides,
    }),
  )
}

describe('ManagePage task pagination', () => {
  it('paginates tasks at 10 per page with numbered controls', async () => {
    primeApi(makePageTasks(25))

    renderPage()
    await screen.findByText('Page Task 1')

    expect(screen.getByText('Page Task 10')).toBeInTheDocument()
    expect(screen.queryByText('Page Task 11')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: '下载任务分页' })
    expect(within(nav).getByText('第 1 / 3 页 · 共 25 条')).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /上一页/ })).toBeDisabled()

    await userEvent.click(within(nav).getByRole('button', { name: '2' }))

    expect(screen.getByText('Page Task 11')).toBeInTheDocument()
    expect(screen.getByText('Page Task 20')).toBeInTheDocument()
    expect(screen.queryByText('Page Task 21')).not.toBeInTheDocument()
    expect(within(nav).getByText('第 2 / 3 页 · 共 25 条')).toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: '3' }))

    expect(screen.getByText('Page Task 21')).toBeInTheDocument()
    expect(screen.queryByText('Page Task 1')).not.toBeInTheDocument()
    expect(within(nav).getByText('第 3 / 3 页 · 共 25 条')).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /下一页/ })).toBeDisabled()

    await userEvent.click(within(nav).getByRole('button', { name: /上一页/ }))

    expect(screen.getByText('Page Task 11')).toBeInTheDocument()
  })

  it('keeps independent pages per tab and resets to page 1 on tab switch', async () => {
    const pending = makePageTasks(21)
    const ingested = Array.from({ length: 21 }, (_, index) =>
      task({
        id: `done-${index + 1}`,
        title: `Done Task ${index + 1}`,
        state: 'READY',
        progress: 100,
        downloadState: null,
        downloadProgress: null,
        downloadSpeedBps: null,
        downloadEtaSec: null,
        torrentState: null,
      }),
    )
    primeApi([...pending, ...ingested])

    renderPage()
    await screen.findByText('Page Task 1')
    let nav = screen.getByRole('navigation', { name: '下载任务分页' })
    await userEvent.click(within(nav).getByRole('button', { name: '3' }))
    expect(screen.getByText('Page Task 21')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /已入库/ }))

    expect(await screen.findByText('Done Task 1')).toBeInTheDocument()
    expect(screen.queryByText('Done Task 21')).not.toBeInTheDocument()
    nav = screen.getByRole('navigation', { name: '下载任务分页' })
    expect(within(nav).getByText('第 1 / 3 页 · 共 21 条')).toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: '3' }))
    expect(screen.getByText('Done Task 21')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /未完成/ }))

    expect(screen.getByText('Page Task 1')).toBeInTheDocument()
    nav = screen.getByRole('navigation', { name: '下载任务分页' })
    expect(within(nav).getByText('第 1 / 3 页 · 共 21 条')).toBeInTheDocument()
  })

  it('keeps the current page on polling and clamps when total pages shrink', async () => {
    const items = makePageTasks(45)
    primeApi(items)
    const pollHandlers: Array<() => void> = []
    const intervalSpy = vi
      .spyOn(window, 'setInterval')
      .mockImplementation((handler: TimerHandler, timeout?: number) => {
        if (timeout === 10_000 && typeof handler === 'function') {
          pollHandlers.push(handler as () => void)
        }
        return 999_999 as unknown as ReturnType<typeof window.setInterval>
      })
    try {
      renderPage()
      await screen.findByText('Page Task 1')
      const nav = screen.getByRole('navigation', { name: '下载任务分页' })
      await userEvent.click(within(nav).getByRole('button', { name: '5' }))
      expect(screen.getByText('Page Task 41')).toBeInTheDocument()

      api.listTasks.mockResolvedValue(taskList(items))
      await act(async () => {
        pollHandlers[0]?.()
      })
      await waitFor(() => expect(screen.getByText('Page Task 41')).toBeInTheDocument())
      expect(screen.queryByText('Page Task 1')).not.toBeInTheDocument()

      api.listTasks.mockResolvedValue(taskList(items.slice(0, 25)))
      await act(async () => {
        pollHandlers[0]?.()
      })

      await waitFor(() => expect(screen.getByText('Page Task 21')).toBeInTheDocument())
      expect(screen.queryByText('Page Task 1')).not.toBeInTheDocument()
      const clampedNav = screen.getByRole('navigation', { name: '下载任务分页' })
      expect(within(clampedNav).getByText('第 3 / 3 页 · 共 25 条')).toBeInTheDocument()
    } finally {
      intervalSpy.mockRestore()
    }
  })

  it('scopes batch selection and select-all to the current page', async () => {
    primeApi(makePageTasks(25))

    renderPage()
    await screen.findByText('Page Task 1')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    expect(screen.getByText('已选 0 / 共 10')).toBeInTheDocument()
    const selectAll = screen.getByRole('checkbox', { name: '全选当前页' })
    await userEvent.click(selectAll)
    expect(screen.getByText('已选 10 / 共 10')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '批量删除 10 个任务' })).toBeInTheDocument()

    const nav = screen.getByRole('navigation', { name: '下载任务分页' })
    await userEvent.click(within(nav).getByRole('button', { name: '2' }))
    expect(screen.getByText('Page Task 11')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 10')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    expect(screen.getByText('已选 10 / 共 10')).toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: '3' }))
    expect(screen.getByText('Page Task 21')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 5')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '全选当前页' })).not.toBeChecked()
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    expect(screen.getByText('已选 5 / 共 5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '批量删除 5 个任务' })).toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: '1' }))
    expect(screen.getByText('Page Task 1')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 10')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '全选当前页' })).not.toBeChecked()
  })

  it('submits only current-page task ids for batch actions with more than 10 tasks', async () => {
    const items = makePageTasks(25)
    primeApi(items)
    api.batchTaskAction.mockImplementation(async ({ action, ids }: ApiBatchTasksInput) =>
      batchResult(action, ids),
    )

    renderPage()
    await screen.findByText('Page Task 1')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('button', { name: '批量删除 10 个任务' }))
    const dialog = await screen.findByRole('dialog', { name: '删除选中的下载任务' })
    await userEvent.click(within(dialog).getByRole('button', { name: '删除任务' }))

    await waitFor(() => expect(api.batchTaskAction).toHaveBeenCalledTimes(1))
    const payload = api.batchTaskAction.mock.calls[0][0] as ApiBatchTasksInput
    expect(payload).toEqual({
      action: 'delete',
      ids: items.slice(0, 10).map((item) => item.id),
    })
  })
})

describe('ManagePage batch task actions', () => {
  it('enters and exits batch selection mode with per-row checkboxes', async () => {
    primeApi([
      task({ id: 'batch-a', title: 'Batch Task A' }),
      task({ id: 'batch-b', title: 'Batch Task B' }),
    ])

    renderPage()
    expect(await screen.findByText('Batch Task A')).toBeInTheDocument()
    expect(document.querySelectorAll('.task-row__checkbox')).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))

    expect(screen.getByRole('group', { name: '批量任务操作' })).toBeInTheDocument()
    expect(document.querySelectorAll('.task-row__checkbox')).toHaveLength(2)
    expect(screen.getByRole('checkbox', { name: '选择任务：Batch Task A' })).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 2')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))

    expect(document.querySelectorAll('.task-row__checkbox')).toHaveLength(0)
    expect(screen.queryByRole('group', { name: '批量任务操作' })).not.toBeInTheDocument()
  })

  it('selects all visible tasks and shows the indeterminate state', async () => {
    primeApi([
      task({ id: 'select-a', title: 'Select Task A' }),
      task({ id: 'select-b', title: 'Select Task B' }),
    ])

    renderPage()
    await screen.findByText('Select Task A')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))

    const selectAll = screen.getByRole('checkbox', { name: '全选当前页' })
    expect(selectAll).not.toBeChecked()

    await userEvent.click(selectAll)

    expect(selectAll).toBeChecked()
    expect(screen.getByText('已选 2 / 共 2')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: '选择任务：Select Task A' }))

    await waitFor(() => expect(selectAll).toBePartiallyChecked())
    expect(screen.getByText('已选 1 / 共 2')).toBeInTheDocument()

    await userEvent.click(selectAll)

    expect(selectAll).toBeChecked()
    expect(screen.getByText('已选 2 / 共 2')).toBeInTheDocument()
  })

  it('clears the selection when switching between pending and ingested views', async () => {
    primeApi([
      task({
        id: 'view-pending',
        title: 'Pending View Task',
        downloadState: 'downloading',
        downloadProgress: 15,
      }),
      task({
        id: 'view-ready',
        title: 'Ingested View Task',
        state: 'READY',
        progress: 100,
        downloadState: null,
        torrentState: null,
      }),
    ])

    renderPage()
    await screen.findByText('Pending View Task')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '选择任务：Pending View Task' }))
    expect(screen.getByText('已选 1 / 共 1')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /已入库/ }))

    expect(screen.getByText('Ingested View Task')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 1')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '选择任务：Ingested View Task' })).not.toBeChecked()

    await userEvent.click(screen.getByRole('button', { name: /未完成/ }))

    expect(screen.getByText('Pending View Task')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 1')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '选择任务：Pending View Task' })).not.toBeChecked()
  })

  it('shows only applicable batch actions with their counts', async () => {
    primeApi([
      task({
        id: 'running',
        title: 'Running Torrent',
        downloadState: 'downloading',
        downloadProgress: 35,
        torrentState: 'downloading',
      }),
      task({
        id: 'paused',
        title: 'Paused Torrent',
        downloadState: 'paused',
        downloadProgress: 70,
        torrentState: 'stoppedDL',
        paused: true,
      }),
      task({
        id: 'failed',
        title: 'Failed Task',
        state: 'FAILED',
        error: 'ffmpeg failed',
        progress: 20,
        downloadState: null,
        torrentState: null,
      }),
      task({
        id: 'queued',
        title: 'Queued Task',
        state: 'QUEUED',
        progress: 0,
        downloadState: null,
        torrentState: null,
      }),
    ])

    renderPage()
    await screen.findByText('Running Torrent')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))

    expect(screen.getByRole('button', { name: '批量暂停 1 个任务' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '批量继续 1 个任务' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '批量开始 1 个任务' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '批量重试 1 个任务' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '批量删除 4 个任务' })).toBeEnabled()

    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '选择任务：Failed Task' }))

    expect(screen.queryByRole('button', { name: /批量暂停/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /批量继续/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /批量开始/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '批量重试 1 个任务' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '批量删除 1 个任务' })).toBeEnabled()
  })

  it('only confirms batch delete and deletes the selected rows after confirmation', async () => {
    const tasks = Array.from({ length: 6 }, (_, index) =>
      task({ id: `delete-${index}`, title: `Delete Task ${index}` }),
    )
    primeApi(tasks)

    renderPage()
    await screen.findByText('Delete Task 0')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('button', { name: '批量删除 6 个任务' }))

    const dialog = await screen.findByRole('dialog', {
      name: '删除选中的下载任务',
    })
    expect(
      within(dialog).getByText(/从 qBittorrent 移除种子，保留已下载文件，不可撤销/),
    ).toBeInTheDocument()
    for (let index = 0; index < 5; index += 1) {
      expect(within(dialog).getByText(`Delete Task ${index}`)).toBeInTheDocument()
    }
    expect(within(dialog).queryByText('Delete Task 5')).not.toBeInTheDocument()
    expect(within(dialog).getByText('…等 6 个任务')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }))

    expect(screen.queryByRole('dialog', { name: '删除选中的下载任务' })).not.toBeInTheDocument()
    expect(api.batchTaskAction).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '批量删除 6 个任务' }))
    const confirmDialog = await screen.findByRole('dialog', {
      name: '删除选中的下载任务',
    })

    api.batchTaskAction.mockImplementation(async ({ action, ids }: ApiBatchTasksInput) =>
      batchResult(action, ids),
    )
    api.listTasks.mockResolvedValue(taskList([]))

    await userEvent.click(within(confirmDialog).getByRole('button', { name: '删除任务' }))

    await waitFor(() =>
      expect(api.batchTaskAction).toHaveBeenCalledWith({
        action: 'delete',
        ids: tasks.map((item) => item.id),
      }),
    )
    await waitFor(() => expect(screen.queryByText('Delete Task 0')).not.toBeInTheDocument())
    expect(await screen.findByText('暂无未完成任务')).toBeInTheDocument()
    expect(screen.getByText('已选 0 / 共 0')).toBeInTheDocument()
    expect(contexts.toast).toHaveBeenCalledWith('已删除 6 个任务')
  })

  it('shows partial failures in a result modal and keeps failed rows selected', async () => {
    const initialTasks = [
      task({
        id: 'retry-ok',
        title: 'Retry OK Task',
        state: 'FAILED',
        progress: 30,
        error: 'initial failure',
        downloadState: null,
        torrentState: null,
      }),
      task({
        id: 'retry-bad',
        title: 'Retry Failed Task',
        state: 'FAILED',
        progress: 10,
        error: 'initial failure',
        downloadState: null,
        torrentState: null,
      }),
    ]
    primeApi(initialTasks)
    api.listTasks.mockResolvedValueOnce(taskList(initialTasks)).mockResolvedValue(
      taskList([
        task({
          id: 'retry-ok',
          title: 'Retry OK Task',
          state: 'QUEUED',
          progress: 0,
          downloadState: null,
          torrentState: null,
        }),
        initialTasks[1],
      ]),
    )
    api.batchTaskAction.mockImplementation(async ({ action, ids }: ApiBatchTasksInput) =>
      batchResult(action, ids, { 'retry-bad': 'Could not reset the task' }),
    )

    renderPage()
    await screen.findByText('Retry OK Task')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('button', { name: '批量重试 2 个任务' }))

    const dialog = await screen.findByRole('dialog', { name: '部分任务未完成' })
    expect(within(dialog).getByText('Retry Failed Task')).toBeInTheDocument()
    expect(within(dialog).getByText('Could not reset the task')).toBeInTheDocument()
    expect(within(dialog).queryByText('Retry OK Task')).not.toBeInTheDocument()
    expect(api.batchTaskAction).toHaveBeenCalledWith({
      action: 'retry',
      ids: ['retry-ok', 'retry-bad'],
    })

    await waitFor(() => expect(screen.getByText('已选 1 / 共 2')).toBeInTheDocument())
    expect(screen.getByRole('checkbox', { name: '选择任务：Retry Failed Task' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '选择任务：Retry OK Task' })).not.toBeChecked()
  })

  it('prunes selected ids that disappear from the visible view on polling refresh', async () => {
    const tasks = [
      task({ id: 'poll-a', title: 'Polling Task A' }),
      task({ id: 'poll-b', title: 'Polling Task B' }),
    ]
    primeApi(tasks)
    const pollHandlers: Array<() => void> = []
    const intervalSpy = vi
      .spyOn(window, 'setInterval')
      .mockImplementation((handler: TimerHandler, timeout?: number) => {
        if (timeout === 10_000 && typeof handler === 'function') {
          pollHandlers.push(handler as () => void)
        }
        return 999_999 as unknown as ReturnType<typeof window.setInterval>
      })

    renderPage()
    await screen.findByText('Polling Task A')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    expect(screen.getByText('已选 2 / 共 2')).toBeInTheDocument()

    api.listTasks.mockResolvedValue(taskList([tasks[0]]))
    await act(async () => {
      pollHandlers[0]?.()
    })

    await waitFor(() => expect(screen.getByText('已选 1 / 共 1')).toBeInTheDocument())
    expect(screen.queryByText('Polling Task B')).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '选择任务：Polling Task A' })).toBeChecked()
    intervalSpy.mockRestore()
  })

  it('disables selection and row actions while a batch request is running', async () => {
    primeApi([
      task({
        id: 'busy-pause',
        title: 'Busy Pause Task',
        downloadState: 'downloading',
        downloadProgress: 45,
        torrentState: 'downloading',
      }),
    ])
    let resolveBatch: (value: ApiBatchTaskResultSet) => void = () => {}
    api.batchTaskAction.mockImplementation(
      () =>
        new Promise<ApiBatchTaskResultSet>((resolve) => {
          resolveBatch = resolve
        }),
    )

    renderPage()
    await screen.findByText('Busy Pause Task')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('button', { name: '批量暂停 1 个任务' }))

    expect(await screen.findByText('处理中 0 / 1')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '选择任务：Busy Pause Task' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: '全选当前页' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '批量暂停 1 个任务' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '暂停任务' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '批量选择' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: '批量暂停 1 个任务' }))
    expect(api.batchTaskAction).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveBatch(batchResult('pause', ['busy-pause']))
    })

    await waitFor(() => expect(screen.queryByText('处理中 0 / 1')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByText('已选 0 / 共 1')).toBeInTheDocument())
    expect(screen.getByRole('checkbox', { name: '选择任务：Busy Pause Task' })).toBeEnabled()
    expect(contexts.toast).toHaveBeenCalledWith('已暂停 1 个任务')
  })

  it('refreshes and keeps the selection when the batch request fails', async () => {
    primeApi([
      task({
        id: 'error-pause',
        title: 'Error Pause Task',
        downloadState: 'downloading',
        downloadProgress: 25,
        torrentState: 'downloading',
      }),
    ])
    api.batchTaskAction.mockRejectedValue(new Error('network down'))

    renderPage()
    await screen.findByText('Error Pause Task')
    await userEvent.click(screen.getByRole('button', { name: '批量选择' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
    await userEvent.click(screen.getByRole('button', { name: '批量暂停 1 个任务' }))

    await waitFor(() =>
      expect(contexts.toast).toHaveBeenCalledWith(
        expect.stringContaining('部分操作可能已生效'),
        'info',
      ),
    )
    expect(screen.queryByText(/处理中/)).not.toBeInTheDocument()
    expect(screen.getByText('已选 1 / 共 1')).toBeInTheDocument()
    expect(api.listTasks.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})

describe('ManagePage demo batch actions', () => {
  it('applies batch delete to local demo tasks without calling the API', async () => {
    contexts.runtime.demoMode = true
    contexts.auth.user = { id: 'demo-user', name: 'Demo', role: 'USER' }

    try {
      renderPage()

      expect(
        await screen.findByText('[ANi] 药屋少女的呢喃 第三季 - 10 [1080p]'),
      ).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: '批量选择' }))

      expect(screen.getByText('演示模式：批量操作仅修改本地任务')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }))
      expect(screen.getByText('已选 2 / 共 2')).toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: '批量删除 2 个任务' }))
      const dialog = await screen.findByRole('dialog', {
        name: '删除选中的下载任务',
      })
      await userEvent.click(within(dialog).getByRole('button', { name: '删除任务' }))

      expect(await screen.findByText('暂无未完成任务')).toBeInTheDocument()
      expect(screen.getByText('已选 0 / 共 0')).toBeInTheDocument()
      expect(contexts.toast).toHaveBeenCalledWith('演示模式：已删除 2 个任务（仅本地）', 'info')
      expect(api.batchTaskAction).not.toHaveBeenCalled()
      expect(api.deleteTask).not.toHaveBeenCalled()
      expect(api.listTasks).not.toHaveBeenCalled()

      await userEvent.click(screen.getByRole('button', { name: /已入库/ }))

      expect(screen.getByText('葬送的芙莉莲 / Sousou no Frieren 全 28 话')).toBeInTheDocument()
    } finally {
      contexts.runtime.demoMode = false
      contexts.auth.user = { id: 'u1', name: 'Admin', role: 'ADMIN' }
    }
  })
})

describe('ManagePage RSS feed mapping', () => {
  it('renders aggregate feeds, masks the token, and shows an unsynced state', async () => {
    primeApi([])
    api.listFeeds.mockResolvedValue([
      makeRssFeed({
        kind: 'AGGREGATE',
        lastSyncAt: null,
        active: true,
      }),
    ])

    renderPage()

    const row = (await screen.findByText('Mikan 本季追番')).closest('.rss-row')
    expect(row).not.toBeNull()
    expect(
      within(row as HTMLElement).getByText('https://mikanani.me/RSS/MyBangumi?token=••••••'),
    ).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText(/聚合 · 自动/)).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('订阅中')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('未同步')).toBeInTheDocument()
  })

  it('shows single-feed metadata, paused state, and the last error over the sync time', async () => {
    primeApi([])
    api.listFeeds.mockResolvedValue([
      makeRssFeed({
        name: '单番订阅',
        kind: 'SINGLE',
        active: false,
        lastSyncAt: new Date().toISOString(),
        lastError: '同步失败：HTTP 502',
      }),
    ])

    renderPage()

    expect(await screen.findByText('单番订阅')).toBeInTheDocument()
    expect(screen.getByText(/单番 · 自动/)).toBeInTheDocument()
    expect(screen.getByText('已暂停')).toBeInTheDocument()
    expect(screen.getByText('同步失败：HTTP 502')).toBeInTheDocument()
  })

  it('pauses an active feed and refreshes the list', async () => {
    primeApi([])
    api.listFeeds.mockResolvedValue([makeRssFeed({ active: true })])
    api.updateFeed.mockResolvedValue(makeRssFeed({ active: false }))

    renderPage()
    const row = (await screen.findByText('Mikan 本季追番')).closest('.rss-row')
    expect(row).not.toBeNull()

    await userEvent.click(within(row as HTMLElement).getByRole('button', { name: '暂停' }))

    expect(api.updateFeed).toHaveBeenCalledWith('feed-1', { active: false })
    expect(contexts.toast).toHaveBeenCalledWith('订阅已暂停')
    await waitFor(() => expect(api.listFeeds).toHaveBeenCalledTimes(2))
  })

  it('enables a paused feed', async () => {
    primeApi([])
    api.listFeeds.mockResolvedValue([makeRssFeed({ active: false })])
    api.updateFeed.mockResolvedValue(makeRssFeed({ active: true }))

    renderPage()
    const row = (await screen.findByText('Mikan 本季追番')).closest('.rss-row')
    expect(row).not.toBeNull()

    await userEvent.click(within(row as HTMLElement).getByRole('button', { name: '启用' }))

    expect(api.updateFeed).toHaveBeenCalledWith('feed-1', { active: true })
    expect(contexts.toast).toHaveBeenCalledWith('订阅已启用')
  })
})
