import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Database,
  Download,
  FileVideo,
  HardDrive,
  Inbox,
  ListChecks,
  Loader2,
  Magnet,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Rss,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
  X,
} from 'lucide-react'
import { Footer } from '../components/Footer'
import { Modal } from '../components/Modal'
import { Pagination } from '../components/Pagination'
import { ApiError } from '../api/client'
import {
  batchTaskAction,
  bindRssItem,
  confirmMatch,
  createFeed,
  createMagnet,
  deleteFeed,
  deleteTask,
  getAcquisitionStats,
  getRssSyncJob,
  getSystemStatus,
  ignoreRssItem,
  importBangumi,
  listFeeds,
  listRssItems,
  listTasks,
  pauseTask,
  resumeTask,
  retryTask,
  searchBangumi,
  syncFeeds,
  updateFeed,
} from '../api/admin'
import type {
  ApiAcquisitionStats,
  ApiBangumiSearchItem,
  ApiBatchTaskAction,
  ApiBatchTaskErrorCode,
  ApiBatchTaskResult,
  ApiBatchTaskResultSet,
  ApiDownloadSummary,
  ApiDownloadTask,
  ApiRssFeed,
  ApiRssFeedKind,
  ApiRssItem,
  ApiSystemStatus,
  ApiTaskState,
  ApiUpdateFeedInput,
} from '../api/types'
import { useAuth } from '../context/AuthContext'
import { useCatalog } from '../context/CatalogContext'
import { initialTasks, rssFeeds, scrapeCandidates } from '../data/mock'
import { useToast } from '../context/ToastContext'
import type { DownloadState, DownloadTask, ScrapeCandidate } from '../types'
import { cx, relativeTime } from '../lib/format'
import { DEMO_MODE } from '../lib/runtime'

const STATE_LABEL: Record<DownloadTask['state'], string> = {
  scraping: '解析中',
  identifying: '识别中',
  downloading: '下载中',
  transcoding: '转码中',
  seeding: '做种中',
  done: '已完成',
  failed: '失败',
  needs_review: '待确认',
}

type TaskQueueView = 'pending' | 'ingested'

type ManageSource = 'demo' | 'api' | 'loading' | 'unavailable'

function nowMs(): number {
  return Date.now()
}

function isIngestedTask(task: DownloadTask): boolean {
  return task.state === 'seeding' || task.state === 'done'
}

const DOWNLOAD_STATE_LABEL: Record<DownloadState, string> = {
  downloading: '下载中',
  queued: '等待下载',
  stalled: '下载阻塞',
  paused: '已暂停',
  seeding: '做种中',
  checking: '校验中',
  error: '下载错误',
  unknown: '状态未知',
}

const API_STATE_MAP: Record<ApiTaskState, DownloadTask['state']> = {
  QUEUED: 'scraping',
  SCRAPING: 'scraping',
  DOWNLOADING: 'downloading',
  IDENTIFYING: 'identifying',
  TRANSCODING: 'transcoding',
  SEEDING: 'seeding',
  READY: 'done',
  FAILED: 'failed',
  NEEDS_REVIEW: 'needs_review',
}

interface FeedView {
  id: string
  name: string
  url: string
  kind: ApiRssFeedKind
  animeId: string | null
  autoImport: boolean
  episodeOffset: number
  active: boolean
  count?: number
  lastSync: string
  lastError?: string | null
}

const TIMEOUT_ERROR_PREFIX = 'TIMEOUT: '
const STALLED_ERROR_PREFIX = 'STALLED: '
// qBittorrent can report a pause change a few seconds after the API call, so keep
// the optimistic value across refreshes until the server agrees or it expires.
const TASK_CONTROL_OVERRIDE_MS = 30_000

type TaskControlAction = 'pause' | 'resume' | 'start' | 'retry'

const TASK_PAGE_SIZE = 10

const BATCH_ACTION_ORDER: ApiBatchTaskAction[] = ['pause', 'resume', 'start', 'retry', 'delete']

const BATCH_ACTION_LABEL: Record<ApiBatchTaskAction, string> = {
  pause: '暂停',
  resume: '继续',
  start: '开始',
  retry: '重试',
  delete: '删除',
}

const BATCH_ACTION_ICON = {
  pause: Pause,
  resume: Play,
  start: Play,
  retry: RotateCcw,
  delete: Trash2,
}

const BATCH_ACTION_DONE: Record<ApiBatchTaskAction, string> = {
  pause: '已暂停',
  resume: '已继续',
  start: '已开始',
  retry: '已重新入队',
  delete: '已删除',
}

const BATCH_ERROR_LABEL: Record<ApiBatchTaskErrorCode, string> = {
  NOT_FOUND: '任务不存在或已被删除',
  NO_TORRENT: '没有关联的 qBittorrent 种子',
  INVALID_STATE: '当前状态不支持该操作',
  QB_FAILED: 'qBittorrent 操作失败',
  INTERNAL: '服务器内部错误',
}

interface BatchFailureItem {
  id: string
  title: string
  code: ApiBatchTaskErrorCode | null
  message: string
}

interface BatchFailureReport {
  action: ApiBatchTaskAction
  total: number
  failures: BatchFailureItem[]
}

function isTaskPaused(task: DownloadTask): boolean {
  return task.downloadState
    ? task.downloadState === 'paused'
    : Boolean(task.paused) && task.state === 'downloading'
}

function hasTaskTorrent(task: DownloadTask): boolean {
  return Boolean(task.torrentState) && !task.downloadStale
}

function batchActionApplies(task: DownloadTask, action: ApiBatchTaskAction): boolean {
  if (action === 'delete') return true
  if (action === 'retry') return task.state === 'failed' || task.state === 'needs_review'
  if (action === 'start') return Boolean(task.canStart)
  if (action === 'pause') return hasTaskTorrent(task) && !isTaskPaused(task)
  return isTaskPaused(task)
}

function batchFailureMessage(result: ApiBatchTaskResult): string {
  if (result.message?.trim()) return result.message.trim()
  if (result.code) return BATCH_ERROR_LABEL[result.code]
  return '操作失败'
}

function applyDemoBatchAction(
  tasks: DownloadTask[],
  action: ApiBatchTaskAction,
  ids: string[],
): DownloadTask[] {
  const idSet = new Set(ids)
  return tasks.flatMap((task) => {
    if (!idSet.has(task.id)) return [task]
    if (action === 'delete') return []
    if (action === 'pause') {
      return [
        {
          ...task,
          paused: true,
          downloadState: task.downloadState ? 'paused' : task.downloadState,
          detail: '已暂停（演示）',
          speed: undefined,
          eta: undefined,
        },
      ]
    }
    if (action === 'resume') {
      const downloadState: DownloadTask['downloadState'] =
        task.downloadState === 'paused'
          ? task.state === 'seeding'
            ? 'seeding'
            : task.state === 'downloading'
              ? 'downloading'
              : 'queued'
          : task.downloadState
      return [
        {
          ...task,
          paused: false,
          downloadState,
          detail: '继续下载（演示）',
        },
      ]
    }
    return [
      {
        ...task,
        state: 'scraping',
        progress: 0,
        paused: false,
        canStart: false,
        timedOut: false,
        stalled: false,
        downloadState: null,
        torrentState: null,
        downloadStale: false,
        speed: undefined,
        eta: undefined,
        detail: action === 'retry' ? '已重新入队（演示）' : '已开始，等待 worker（演示）',
      },
    ]
  })
}

const DEMO_CONTROL_HINT: Record<TaskControlAction, string> = {
  pause: '演示模式：暂停由 worker 模拟',
  resume: '演示模式：继续由 worker 模拟',
  start: '演示模式：任务开始由 worker 模拟',
  retry: '演示模式：任务重试由 worker 模拟',
}

interface TaskPauseOverride {
  paused: boolean
  expiresAt: number
}

function mapApiTask(task: ApiDownloadTask): DownloadTask {
  const dbSpeedBps = task.speedBps === null ? null : Number(task.speedBps)
  const error = task.error
  const downloadPhase =
    task.state === 'QUEUED' || task.state === 'DOWNLOADING' || task.state === 'SEEDING'
  const downloadStale = downloadPhase && Boolean(task.downloadStale)
  const hasDownloadOverlay = downloadPhase && !downloadStale
  const reportedDownloadState = hasDownloadOverlay ? task.downloadState : null
  const downloadState =
    task.paused && reportedDownloadState
      ? 'paused'
      : reportedDownloadState === 'paused'
        ? task.state === 'QUEUED'
          ? 'queued'
          : task.state === 'SEEDING'
            ? 'seeding'
            : 'downloading'
        : (reportedDownloadState ?? (task.state === 'QUEUED' ? 'queued' : null))
  const downloadProgress = hasDownloadOverlay ? task.downloadProgress : null
  const downloadSpeedBps = hasDownloadOverlay ? task.downloadSpeedBps : null
  const downloadEtaSec = hasDownloadOverlay ? task.downloadEtaSec : null
  const stalled = downloadState === 'stalled' || error?.startsWith(STALLED_ERROR_PREFIX) === true
  const paused = downloadState === 'paused'
  const timedOut =
    !stalled &&
    !paused &&
    (error?.startsWith(TIMEOUT_ERROR_PREFIX) ||
      Boolean(
        error &&
        /(no seeds|made no progress|did not appear in qbittorrent|timed out after)/i.test(error),
      ))
  const detail = stalled
    ? error?.startsWith(STALLED_ERROR_PREFIX)
      ? error.slice(STALLED_ERROR_PREFIX.length)
      : '下载阻塞，等待 peer 或做种'
    : timedOut
      ? error!.slice(TIMEOUT_ERROR_PREFIX.length)
      : paused
        ? '已暂停，点击继续恢复下载'
        : (error ??
          (downloadState === 'queued'
            ? task.torrentState
              ? 'qBittorrent 队列等待中'
              : '等待下载'
            : downloadState === 'downloading'
              ? 'qBittorrent 正在下载'
              : downloadState === 'checking'
                ? 'qBittorrent 正在校验'
                : downloadState === 'seeding'
                  ? '已入库，正在做种'
                  : task.state === 'NEEDS_REVIEW'
                    ? '识别完成，等待人工确认'
                    : task.state === 'READY'
                      ? '入库完成'
                      : task.state === 'SEEDING'
                        ? '已入库，正在做种'
                        : 'Worker 处理中'))
  const progress = downloadProgress ?? task.progress
  const speedBps = downloadSpeedBps ?? dbSpeedBps
  const etaSec = downloadEtaSec ?? task.etaSec
  return {
    id: task.id,
    title: task.title || task.fileName || task.id,
    animeSlug: null,
    kind: task.magnet ? 'magnet' : 'rss',
    state: API_STATE_MAP[task.state],
    progress,
    detail,
    size: '—',
    speed:
      speedBps && Number.isFinite(speedBps) && speedBps > 0
        ? `${(speedBps / 1_000_000).toFixed(1)} MB/s`
        : undefined,
    eta:
      etaSec && etaSec > 0 && etaSec < 86_400
        ? `约 ${Math.max(1, Math.ceil(etaSec / 60))} 分钟`
        : undefined,
    timedOut,
    stalled,
    paused,
    canStart: task.state === 'QUEUED' && !task.torrentState,
    downloadState,
    downloadProgress: downloadProgress ?? null,
    downloadSpeedBps: downloadSpeedBps ?? null,
    downloadEtaSec: downloadEtaSec ?? null,
    torrentState: hasDownloadOverlay ? task.torrentState : null,
    downloadStale,
  }
}

function mapApiFeed(feed: ApiRssFeed): FeedView {
  return {
    id: feed.id,
    name: feed.name,
    url: feed.url,
    kind: feed.kind,
    animeId: feed.animeId,
    autoImport: feed.autoImport,
    episodeOffset: feed.episodeOffset,
    active: feed.active,
    lastSync: feed.lastSyncAt ? relativeTime(Date.parse(feed.lastSyncAt)) : '未同步',
    lastError: feed.lastError,
  }
}

function demoFeedViews(): FeedView[] {
  return rssFeeds.map((feed) => ({
    ...feed,
    kind: 'AGGREGATE',
    animeId: null,
    autoImport: true,
    episodeOffset: 0,
  }))
}

function maskedFeedUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (!url.searchParams.has('token')) return raw
    return raw.replace(/([?&]token=)[^&]*/i, '$1••••••')
  } catch {
    return raw
  }
}

function safeBangumiImage(raw: string | null): string | undefined {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return undefined
    if (url.hostname !== 'bgm.tv' && !url.hostname.endsWith('.bgm.tv')) {
      return undefined
    }
    return url.toString()
  } catch {
    return undefined
  }
}

function uptimeLabel(seconds: number): string {
  const hours = Math.floor(seconds / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

export function ManagePage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  return <ManagePageContent key={isAdmin ? 'admin' : 'guest'} isAdmin={isAdmin} />
}

function ManagePageContent({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast()
  const { refresh: refreshAuth } = useAuth()
  const { items, apiIdFor, refresh: refreshCatalog } = useCatalog()
  const [demoTasks, setDemoTasks] = useState<DownloadTask[]>(() => (DEMO_MODE ? initialTasks : []))
  const [apiTasks, setApiTasks] = useState<ApiDownloadTask[]>([])
  const [feeds, setFeeds] = useState<FeedView[]>(() => (DEMO_MODE ? demoFeedViews() : []))
  const [stats, setStats] = useState<ApiAcquisitionStats | null>(null)
  const [downloads, setDownloads] = useState<ApiDownloadSummary | null>(null)
  const [systemStatus, setSystemStatus] = useState<ApiSystemStatus | null>(null)
  const [reviewCount, setReviewCount] = useState(0)
  const [rssReview, setRssReview] = useState<ApiRssItem[]>([])
  const [reviewBindings, setReviewBindings] = useState<
    Record<string, { animeId: string; episode: string }>
  >({})
  const [reviewBusy, setReviewBusy] = useState<string | null>(null)
  const [reviewRememberOffsets, setReviewRememberOffsets] = useState<Record<string, boolean>>({})
  const [source, setSource] = useState<ManageSource>(DEMO_MODE ? 'demo' : 'loading')
  const [magnet, setMagnet] = useState('')
  const [feedName, setFeedName] = useState('')
  const [feedUrl, setFeedUrl] = useState('')
  const [feedKind, setFeedKind] = useState<ApiRssFeedKind>('AGGREGATE')
  const [feedAnimeId, setFeedAnimeId] = useState('')
  const [feedAutoImport, setFeedAutoImport] = useState(true)
  const [feedOffset, setFeedOffset] = useState('0')
  const [feedSubmitting, setFeedSubmitting] = useState(false)
  const [feedToggling, setFeedToggling] = useState<string | null>(null)
  const [editingFeed, setEditingFeed] = useState<FeedView | null>(null)
  const [editName, setEditName] = useState('')
  const [editUrl, setEditUrl] = useState('')
  const [editKind, setEditKind] = useState<ApiRssFeedKind>('AGGREGATE')
  const [editAnimeId, setEditAnimeId] = useState('')
  const [editAutoImport, setEditAutoImport] = useState(true)
  const [editOffset, setEditOffset] = useState('0')
  const [editActive, setEditActive] = useState(true)
  const [editSaving, setEditSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<FeedView | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [taskQueueView, setTaskQueueView] = useState<TaskQueueView>('pending')
  const [taskPage, setTaskPage] = useState(1)
  const [taskDeleteTarget, setTaskDeleteTarget] = useState<DownloadTask | null>(null)
  const [taskDeleteBusy, setTaskDeleteBusy] = useState(false)
  const [taskControlBusy, setTaskControlBusy] = useState<Record<string, boolean>>({})
  const [batchMode, setBatchMode] = useState(false)
  const [selectedTaskIdsState, setSelectedTaskIdsState] = useState<{
    source: ManageSource
    visibleKey: string
    ids: Set<string>
  }>(() => ({ source, visibleKey: '', ids: new Set<string>() }))
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const [batchDeleteState, setBatchDeleteState] = useState<{
    source: ManageSource
    open: boolean
  }>(() => ({ source, open: false }))
  const [batchFailureReport, setBatchFailureReport] = useState<BatchFailureReport | null>(null)
  const [rssSyncing, setRssSyncing] = useState(false)
  const [bangumiSearchFor, setBangumiSearchFor] = useState<string | null>(null)
  const [bangumiQuery, setBangumiQuery] = useState('')
  const [bangumiResults, setBangumiResults] = useState<ApiBangumiSearchItem[]>([])
  const [bangumiSearching, setBangumiSearching] = useState(false)
  const [bangumiImporting, setBangumiImporting] = useState<number | null>(null)
  const [bangumiError, setBangumiError] = useState<string | null>(null)
  const bangumiAbort = useRef<AbortController | null>(null)
  const [demoCandidate, setDemoCandidate] = useState<ScrapeCandidate | null>(
    DEMO_MODE ? (scrapeCandidates[0] ?? null) : null,
  )
  const counter = useRef(0)
  const requestRef = useRef<AbortController | null>(null)
  const requestId = useRef(0)
  const mountedRef = useRef(true)
  const pauseOverrides = useRef<Map<string, TaskPauseOverride>>(new Map())
  const deletedTaskIds = useRef<Set<string>>(new Set())
  const batchBusyRef = useRef(false)
  const selectAllRef = useRef<HTMLInputElement | null>(null)
  const batchBusy = batchProgress !== null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestId.current += 1
      requestRef.current?.abort()
      bangumiAbort.current?.abort()
    }
  }, [])

  const clearApiData = useCallback(() => {
    setApiTasks([])
    setStats(null)
    setDownloads(null)
    setSystemStatus(null)
    setReviewCount(0)
    setRssReview([])
    setFeeds(DEMO_MODE ? demoFeedViews() : [])
  }, [])

  const refresh = useCallback(async () => {
    if (!mountedRef.current) return
    if (batchBusyRef.current) return
    if (!isAdmin) return
    const id = ++requestId.current
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    const timer = window.setTimeout(() => controller.abort(), 15_000)
    try {
      const loadTasks = async () => {
        const first = await listTasks({ pageSize: 100 }, controller.signal)
        const items = [...first.items]
        const lastPage = Math.min(first.totalPages, 20)
        for (let page = 2; page <= lastPage; page += 1) {
          const next = await listTasks({ pageSize: 100, page }, controller.signal)
          items.push(...next.items)
        }
        return { items, downloads: first.downloads }
      }
      const [taskResult, feedResult, statsResult, reviewResult, statusResult] = await Promise.all([
        loadTasks(),
        listFeeds(controller.signal),
        getAcquisitionStats(controller.signal),
        listRssItems({ state: 'NEEDS_REVIEW', pageSize: 20 }, controller.signal),
        getSystemStatus(controller.signal).catch(() => null),
      ])
      const taskItems = taskResult.items
      if (!mountedRef.current || id !== requestId.current || !isAdmin) return
      const now = Date.now()
      setApiTasks(
        taskItems
          .filter((task) => !deletedTaskIds.current.has(task.id))
          .map((task) => {
            const override = pauseOverrides.current.get(task.id)
            if (!override) return task
            if (override.expiresAt <= now || Boolean(task.paused) === override.paused) {
              pauseOverrides.current.delete(task.id)
              return task
            }
            return { ...task, paused: override.paused }
          }),
      )
      setFeeds(feedResult.map(mapApiFeed))
      setStats(statsResult)
      setDownloads(taskResult.downloads)
      setSystemStatus(statusResult)
      setRssReview(reviewResult.items)
      setReviewCount(reviewResult.total)
      setSource('api')
    } catch (error) {
      if (!mountedRef.current || id !== requestId.current) return
      setSource(DEMO_MODE ? 'demo' : 'unavailable')
      clearApiData()
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        void refreshAuth()
      }
    } finally {
      window.clearTimeout(timer)
    }
  }, [refreshAuth, clearApiData, isAdmin])

  useEffect(() => {
    if (!isAdmin) return
    void refresh()
    const interval = window.setInterval(() => {
      if (!batchBusyRef.current) void refresh()
    }, 10_000)
    return () => {
      window.clearInterval(interval)
      requestId.current += 1
      requestRef.current?.abort()
    }
  }, [isAdmin, refresh])

  useEffect(() => {
    if (!DEMO_MODE || source === 'api') return
    const timer = window.setInterval(() => {
      setDemoTasks((prev) =>
        prev.map((task) => {
          if (!task.id.startsWith('demo-')) return task
          if (task.state === 'scraping') {
            return {
              ...task,
              state: 'downloading',
              progress: 4,
              detail: 'qBittorrent 已接管 · 正在连接 peer',
              speed: '9.8 MB/s',
              eta: '约 3 分钟',
            }
          }
          if (task.state === 'downloading') {
            const progress = Math.min(96, task.progress + 4)
            if (progress >= 96) {
              return {
                ...task,
                progress: 96,
                state: 'transcoding',
                detail: 'ffmpeg 正在切 HLS',
                speed: undefined,
                eta: undefined,
              }
            }
            return { ...task, progress }
          }
          if (task.state === 'transcoding') {
            if (task.progress >= 100) {
              return {
                ...task,
                state: 'seeding',
                progress: 100,
                detail: '入库完成 · 已生成 HLS',
              }
            }
            return { ...task, progress: Math.min(100, task.progress + 2) }
          }
          return task
        }),
      )
    }, 1200)
    return () => window.clearInterval(timer)
  }, [source])

  const slugForApiTask = (task: ApiDownloadTask) => {
    if (!task.animeId) return null
    return items.find((anime) => apiIdFor(anime.slug) === task.animeId)?.slug ?? null
  }

  const tasks: DownloadTask[] =
    source === 'api'
      ? apiTasks.map((task) => ({ ...mapApiTask(task), animeSlug: slugForApiTask(task) }))
      : DEMO_MODE
        ? demoTasks
        : []
  const pendingTasks = tasks.filter((task) => !isIngestedTask(task))
  const ingestedTasks = tasks.filter(isIngestedTask)
  const visibleTasks = taskQueueView === 'ingested' ? ingestedTasks : pendingTasks
  const taskTotalPages = Math.ceil(visibleTasks.length / TASK_PAGE_SIZE)
  const currentTaskPage = taskTotalPages === 0 ? 1 : Math.min(taskPage, taskTotalPages)
  const pagedTasks = visibleTasks.slice(
    (currentTaskPage - 1) * TASK_PAGE_SIZE,
    currentTaskPage * TASK_PAGE_SIZE,
  )

  if (taskTotalPages === 0) {
    if (taskPage !== 1) setTaskPage(1)
  } else if (taskPage > taskTotalPages) {
    setTaskPage(taskTotalPages)
  }

  const taskEmpty =
    source === 'loading'
      ? { title: '正在读取任务', detail: '正在从 API 获取下载队列。' }
      : source === 'unavailable'
        ? { title: '队列不可用', detail: 'API 未连接，暂时无法读取任务。' }
        : taskQueueView === 'ingested'
          ? { title: '暂无已入库任务', detail: '转码完成并入库后会出现在这里。' }
          : { title: '暂无未完成任务', detail: '所有任务都已完成入库。' }
  const visibleTaskIds = pagedTasks.map((task) => task.id)
  const visibleTaskIdsKey = `${taskQueueView}\n${currentTaskPage}\n${visibleTaskIds.join('\n')}`
  const visibleIdSet = new Set(visibleTaskIds)
  if (selectedTaskIdsState.source !== source) {
    setSelectedTaskIdsState({ source, visibleKey: visibleTaskIdsKey, ids: new Set<string>() })
  } else if (selectedTaskIdsState.visibleKey !== visibleTaskIdsKey) {
    setSelectedTaskIdsState({
      source,
      visibleKey: visibleTaskIdsKey,
      ids: new Set([...selectedTaskIdsState.ids].filter((id) => visibleIdSet.has(id))),
    })
  }
  if (batchDeleteState.source !== source) {
    setBatchDeleteState({ source, open: false })
  }
  const selectedTaskIds = selectedTaskIdsState.ids
  const batchDeleteOpen = batchDeleteState.source === source && batchDeleteState.open
  const setSelectedTaskIds = (update: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    setSelectedTaskIdsState((prev) => {
      const baseIds =
        prev.source === source && prev.visibleKey === visibleTaskIdsKey
          ? prev.ids
          : new Set<string>()
      const nextIds = typeof update === 'function' ? update(baseIds) : update
      return { source, visibleKey: visibleTaskIdsKey, ids: nextIds }
    })
  }
  const setBatchDeleteOpen = (open: boolean) => {
    setBatchDeleteState({ source, open })
  }
  const selectedVisibleTasks = pagedTasks.filter((task) => selectedTaskIds.has(task.id))
  const selectedCount = selectedVisibleTasks.length
  const allVisibleSelected = pagedTasks.length > 0 && selectedCount === pagedTasks.length
  const someVisibleSelected = selectedCount > 0 && !allVisibleSelected
  const batchActionOptions = BATCH_ACTION_ORDER.map((action) => ({
    action,
    label: BATCH_ACTION_LABEL[action],
    icon: BATCH_ACTION_ICON[action],
    count: selectedVisibleTasks.filter((task) => batchActionApplies(task, action)).length,
  })).filter((option) => option.count > 0)

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected
    }
  }, [someVisibleSelected, batchMode])

  const apiCandidates = apiTasks.filter((task) => task.state === 'NEEDS_REVIEW')
  const candidateTask = apiCandidates[0]
  const candidate: ScrapeCandidate | null =
    source === 'api'
      ? candidateTask
        ? {
            id: candidateTask.id,
            animeSlug: slugForApiTask(candidateTask) ?? '',
            fileName: candidateTask.fileName ?? candidateTask.title,
            confidence: Math.round((candidateTask.matchConfidence ?? 0) * 100),
            episode: candidateTask.matchedEpisode ?? 0,
            source: candidateTask.title,
          }
        : null
      : DEMO_MODE
        ? demoCandidate
        : null
  const candidateAnime = candidate?.animeSlug
    ? items.find((anime) => anime.slug === candidate.animeSlug)
    : undefined
  const taskReviewKey = candidateTask
    ? `${candidateTask.id}\u0000${candidateTask.animeId ?? ''}\u0000${candidateTask.matchedEpisode ?? ''}`
    : ''
  const [taskReviewDraft, setTaskReviewDraft] = useState<{
    key: string
    animeId: string
    episode: string
  } | null>(null)
  if (!candidateTask && taskReviewDraft !== null) {
    setTaskReviewDraft(null)
  }
  const taskReviewDraftMatches = taskReviewDraft !== null && taskReviewDraft.key === taskReviewKey
  const taskReviewAnimeId = taskReviewDraftMatches
    ? taskReviewDraft.animeId
    : (candidateTask?.animeId ?? '')
  const taskReviewEpisode = taskReviewDraftMatches
    ? taskReviewDraft.episode
    : candidateTask?.matchedEpisode != null
      ? String(candidateTask.matchedEpisode)
      : ''
  const setTaskReviewAnimeId = (value: string) => {
    setTaskReviewDraft({ key: taskReviewKey, animeId: value, episode: taskReviewEpisode })
  }
  const setTaskReviewEpisode = (value: string) => {
    setTaskReviewDraft({ key: taskReviewKey, animeId: taskReviewAnimeId, episode: value })
  }

  const apiErrorMessage = (error: unknown) =>
    error instanceof ApiError ? error.message : 'API 请求失败'

  const handleApiError = (error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      void refreshAuth()
    }
    toast(apiErrorMessage(error), 'info')
  }

  const apiUnavailable = () => {
    toast(DEMO_MODE ? '后端管理 API 不可用，当前是演示数据' : '后端管理 API 不可用', 'info')
  }

  const addMagnet = async () => {
    const value = magnet.trim()
    if (!value) return
    if (!value.startsWith('magnet:') && !/^https?:\/\//.test(value)) {
      toast('请输入合法的 magnet 链接或种子地址', 'info')
      return
    }

    if (!isAdmin && !DEMO_MODE) {
      toast('需要管理员登录后才能提交下载任务', 'info')
      return
    }

    if (isAdmin) {
      if (source !== 'api') {
        apiUnavailable()
        return
      }
      if (!value.toLowerCase().startsWith('magnet:')) {
        toast('后端当前只接受 magnet: 磁力链', 'info')
        return
      }
      try {
        await createMagnet({ magnet: value })
        setMagnet('')
        toast('磁力链已加入后端队列')
        void refresh()
      } catch (error) {
        handleApiError(error)
      }
      return
    }

    let title = '新磁力任务 · 等待识别'
    try {
      const url = new URL(value)
      const dn = url.searchParams.get('dn')
      if (dn) title = dn
    } catch {
      // ignore
    }
    counter.current += 1
    const task: DownloadTask = {
      id: `demo-${Date.now()}-${counter.current}`,
      title,
      animeSlug: null,
      kind: 'magnet',
      state: 'scraping',
      progress: 1,
      detail: '正在读取 infohash · 匹配 Bangumi 条目',
      size: '—',
    }
    setDemoTasks((prev) => [task, ...prev])
    setMagnet('')
    toast('磁力链已加入演示队列')
  }

  const syncRss = async () => {
    if (!isAdmin) {
      if (DEMO_MODE) {
        toast('RSS 订阅已同步，3 个新任务入队（演示）', 'info')
      } else {
        toast('需要管理员登录后才能同步 RSS', 'info')
      }
      return
    }
    if (source !== 'api') {
      apiUnavailable()
      return
    }
    setRssSyncing(true)
    try {
      const queued = await syncFeeds()
      toast(
        queued.status === 'existing' ? 'RSS 同步已在队列中执行' : 'RSS 同步已加入后台队列',
        'info',
      )
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_500))
        if (!mountedRef.current) return
        const job = await getRssSyncJob(queued.jobId)
        if (job.state === 'completed' && job.result) {
          const failed = job.result.feeds.filter((feed) => feed.error)
          if (failed.length > 0) {
            toast(
              `RSS 同步完成，${failed.length} 个订阅失败：${failed[0].error ?? '未知错误'}`,
              'info',
            )
          } else {
            toast(
              `RSS 同步完成 · 新增 ${job.result.created} 条 · 待审核 ${job.result.review} 条`,
              'info',
            )
          }
          void refresh()
          return
        }
        if (job.state === 'failed') {
          toast(job.error ?? 'RSS 同步失败', 'info')
          void refresh()
          return
        }
      }
      toast('RSS 同步仍在后台执行，稍后刷新查看结果', 'info')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      if (mountedRef.current) setRssSyncing(false)
    }
  }

  const addFeed = async () => {
    if (!isAdmin) {
      toast('登录管理员后才能添加订阅', 'info')
      return
    }
    if (source !== 'api') {
      apiUnavailable()
      return
    }
    const url = feedUrl.trim()
    if (!url) {
      toast('请填写 RSS 地址', 'info')
      return
    }
    setFeedSubmitting(true)
    try {
      await createFeed({
        name: feedName.trim() || 'Mikan 订阅',
        url,
        kind: feedKind,
        animeId: feedKind === 'SINGLE' && feedAnimeId ? feedAnimeId : undefined,
        autoImport: feedAutoImport,
        episodeOffset: Number.parseInt(feedOffset, 10) || 0,
      })
      setFeedName('')
      setFeedUrl('')
      setFeedAnimeId('')
      setFeedOffset('0')
      toast('订阅已添加，下一轮同步会自动导入/下载')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setFeedSubmitting(false)
    }
  }

  const toggleFeed = async (feed: FeedView) => {
    if (!isAdmin || source !== 'api') {
      apiUnavailable()
      return
    }
    setFeedToggling(feed.id)
    try {
      await updateFeed(feed.id, { active: !feed.active })
      toast(feed.active ? '订阅已暂停' : '订阅已启用')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setFeedToggling(null)
    }
  }

  const openFeedEdit = (feed: FeedView) => {
    if (!isAdmin || source !== 'api') {
      apiUnavailable()
      return
    }
    setEditingFeed(feed)
    setEditName(feed.name)
    setEditUrl('')
    setEditKind(feed.kind)
    setEditAnimeId(feed.animeId ?? '')
    setEditAutoImport(feed.autoImport)
    setEditOffset(String(feed.episodeOffset))
    setEditActive(feed.active)
  }

  const closeFeedEdit = () => {
    if (!editSaving) setEditingFeed(null)
  }

  const saveFeedEdit = async () => {
    if (!editingFeed) return
    if (!editName.trim()) {
      toast('订阅名称不能为空', 'info')
      return
    }
    setEditSaving(true)
    try {
      const input: ApiUpdateFeedInput = {
        name: editName.trim(),
        kind: editKind,
        animeId: editAnimeId || null,
        autoImport: editAutoImport,
        episodeOffset: Number.parseInt(editOffset, 10) || 0,
        active: editActive,
      }
      const nextUrl = editUrl.trim()
      if (nextUrl) input.url = nextUrl
      await updateFeed(editingFeed.id, input)
      setEditingFeed(null)
      toast('订阅已更新')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setEditSaving(false)
    }
  }

  const confirmDeleteFeed = async () => {
    if (!deleteTarget) return
    setDeleteBusy(true)
    try {
      await deleteFeed(deleteTarget.id)
      setDeleteTarget(null)
      toast('订阅已删除')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setDeleteBusy(false)
    }
  }

  const runBangumiSearch = async (query: string) => {
    const q = query.trim()
    if (!q) return
    bangumiAbort.current?.abort()
    const controller = new AbortController()
    bangumiAbort.current = controller
    setBangumiSearching(true)
    setBangumiError(null)
    try {
      const result = await searchBangumi(q, 10, controller.signal)
      if (!mountedRef.current || bangumiAbort.current !== controller) return
      setBangumiResults(result.items)
      if (result.items.length === 0) setBangumiError('没有找到匹配的 Bangumi 条目')
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return
      setBangumiError(apiErrorMessage(error))
    } finally {
      if (bangumiAbort.current === controller) setBangumiSearching(false)
    }
  }

  const toggleBangumiSearch = (item: ApiRssItem) => {
    if (bangumiSearchFor === item.id) {
      bangumiAbort.current?.abort()
      setBangumiSearchFor(null)
      return
    }
    const query = item.parsedTitle?.trim() || item.title.trim()
    setBangumiSearchFor(item.id)
    setBangumiQuery(query)
    setBangumiResults([])
    setBangumiError(null)
    void runBangumiSearch(query)
  }

  const chooseBangumiResult = async (item: ApiRssItem, result: ApiBangumiSearchItem) => {
    const episode = item.episode != null ? String(item.episode) : ''
    const bind = (animeId: string) =>
      setReviewBindings((prev) => ({
        ...prev,
        [item.id]: { animeId, episode: prev[item.id]?.episode ?? episode },
      }))

    if (result.imported && result.animeId) {
      bind(result.animeId)
      setBangumiSearchFor(null)
      toast('已选择该番剧，点击绑定创建任务')
      return
    }

    setBangumiImporting(result.bangumiId)
    try {
      const imported = await importBangumi(result.bangumiId, AbortSignal.timeout(150_000))
      await refreshCatalog()
      bind(imported.anime.id)
      setBangumiResults((prev) =>
        prev.map((entry) =>
          entry.bangumiId === result.bangumiId
            ? {
                ...entry,
                imported: true,
                animeId: imported.anime.id,
                slug: imported.anime.slug,
              }
            : entry,
        ),
      )
      setBangumiSearchFor(null)
      toast(
        imported.created ? '已导入 Bangumi 条目，点击绑定创建任务' : '条目已存在，点击绑定创建任务',
      )
    } catch (error) {
      handleApiError(error)
    } finally {
      setBangumiImporting(null)
    }
  }

  const bindReviewItem = async (item: ApiRssItem) => {
    const binding = reviewBindings[item.id]
    const animeId = binding?.animeId || item.animeId || ''
    const episodeNumber = Number(binding?.episode ?? item.episode)
    if (!animeId) {
      toast('请选择要绑定的番剧', 'info')
      return
    }
    if (!Number.isFinite(episodeNumber) || episodeNumber <= 0) {
      toast('请填写正确的集数', 'info')
      return
    }
    setReviewBusy(item.id)
    try {
      await bindRssItem(item.id, {
        animeId,
        episodeNumber,
        rememberOffset: Boolean(reviewRememberOffsets[item.id]),
      })
      setBangumiSearchFor(null)
      setReviewRememberOffsets((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
      toast('已绑定并加入下载队列')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setReviewBusy(null)
    }
  }

  const ignoreReviewItem = async (item: ApiRssItem) => {
    setReviewBusy(item.id)
    try {
      await ignoreRssItem(item.id)
      setBangumiSearchFor(null)
      toast('已忽略该 RSS 条目')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setReviewBusy(null)
    }
  }

  const ignoreCandidate = () => {
    if (source === 'api' || !DEMO_MODE) {
      toast('后端暂未提供忽略接口，该任务仍待确认', 'info')
      return
    }
    setDemoCandidate(null)
    toast('已忽略本条目，保留原文件名', 'info')
  }

  const confirmCandidate = async () => {
    if (source !== 'api') {
      if (!DEMO_MODE) {
        apiUnavailable()
        return
      }
      setDemoCandidate(null)
      toast('已确认匹配，开始生成 HLS（演示）')
      return
    }
    if (!candidateTask) return
    const animeId = taskReviewAnimeId || candidateTask.animeId
    const episodeNumber = Number(taskReviewEpisode || candidateTask.matchedEpisode)
    if (!animeId) {
      toast('请选择目标番剧', 'info')
      return
    }
    if (!Number.isFinite(episodeNumber) || episodeNumber <= 0) {
      toast('请填写正确的目标集数', 'info')
      return
    }
    try {
      await confirmMatch(candidateTask.id, {
        animeId,
        episodeNumber,
      })
      toast('已确认匹配，开始生成 HLS')
      void refresh()
    } catch (error) {
      handleApiError(error)
    }
  }

  const runTaskControl = async (task: DownloadTask, action: TaskControlAction) => {
    if (source !== 'api') {
      if (!DEMO_MODE) {
        apiUnavailable()
        return
      }
      toast(DEMO_CONTROL_HINT[action], 'info')
      return
    }
    if (taskControlBusy[task.id]) return
    if (batchBusyRef.current) return
    setTaskControlBusy((prev) => ({ ...prev, [task.id]: true }))
    try {
      if (action === 'pause') {
        await pauseTask(task.id)
        pauseOverrides.current.set(task.id, {
          paused: true,
          expiresAt: nowMs() + TASK_CONTROL_OVERRIDE_MS,
        })
        setApiTasks((prev) =>
          prev.map((item) => (item.id === task.id ? { ...item, paused: true } : item)),
        )
        toast('任务已暂停')
      } else if (action === 'resume') {
        await resumeTask(task.id)
        pauseOverrides.current.set(task.id, {
          paused: false,
          expiresAt: nowMs() + TASK_CONTROL_OVERRIDE_MS,
        })
        setApiTasks((prev) =>
          prev.map((item) => (item.id === task.id ? { ...item, paused: false } : item)),
        )
        toast('任务已继续')
      } else {
        await retryTask(task.id)
        toast(action === 'start' ? '任务已开始' : '任务已重新入队')
      }
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setTaskControlBusy((prev) => {
        const next = { ...prev }
        delete next[task.id]
        return next
      })
    }
  }

  const toggleBatchMode = () => {
    if (batchBusyRef.current) return
    setBatchMode((prev) => !prev)
    setSelectedTaskIds(new Set())
    setBatchDeleteOpen(false)
  }

  const changeTaskQueueView = (view: TaskQueueView) => {
    if (view === taskQueueView) return
    setTaskQueueView(view)
    setTaskPage(1)
    setSelectedTaskIds(new Set())
    setBatchDeleteOpen(false)
  }

  const changeTaskPage = (nextPage: number) => {
    if (batchBusyRef.current) return
    const pageCount = Math.max(1, taskTotalPages)
    const safePage = Math.min(pageCount, Math.max(1, nextPage))
    if (safePage === currentTaskPage) return
    setTaskPage(safePage)
    setSelectedTaskIds(new Set())
    setBatchDeleteOpen(false)
  }

  const toggleTaskSelection = (id: string) => {
    if (batchBusyRef.current) return
    setSelectedTaskIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    if (batchBusyRef.current) return
    setSelectedTaskIds((prev) => {
      const allSelected = visibleTaskIds.length > 0 && visibleTaskIds.every((id) => prev.has(id))
      return allSelected ? new Set() : new Set(visibleTaskIds)
    })
  }

  const applyBatchSuccesses = (action: ApiBatchTaskAction, succeeded: Set<string>) => {
    if (succeeded.size === 0) return
    if (action === 'delete') {
      for (const id of succeeded) {
        deletedTaskIds.current.add(id)
        pauseOverrides.current.delete(id)
      }
      setApiTasks((prev) => prev.filter((task) => !succeeded.has(task.id)))
      return
    }
    if (action === 'pause' || action === 'resume') {
      const paused = action === 'pause'
      for (const id of succeeded) {
        pauseOverrides.current.set(id, {
          paused,
          expiresAt: nowMs() + TASK_CONTROL_OVERRIDE_MS,
        })
      }
      setApiTasks((prev) =>
        prev.map((task) => (succeeded.has(task.id) ? { ...task, paused } : task)),
      )
      return
    }
    setApiTasks((prev) =>
      prev.map((task) =>
        succeeded.has(task.id)
          ? {
              ...task,
              state: 'QUEUED' as const,
              paused: false,
              progress: 0,
              error: null,
              downloadState: null,
              downloadProgress: null,
              downloadSpeedBps: null,
              downloadEtaSec: null,
              torrentState: null,
            }
          : task,
      ),
    )
  }

  const executeBatch = async (action: ApiBatchTaskAction, rawIds: string[]) => {
    if (batchBusyRef.current) return
    const ids = Array.from(new Set(rawIds))
    if (ids.length === 0) return
    const requestedIdSet = new Set(ids)
    const titles = new Map(pagedTasks.map((task) => [task.id, task.title] as const))

    batchBusyRef.current = true
    setBatchFailureReport(null)
    setBatchDeleteOpen(false)
    setBatchProgress({ done: 0, total: ids.length })

    if (source !== 'api') {
      if (!DEMO_MODE) {
        batchBusyRef.current = false
        setBatchProgress(null)
        apiUnavailable()
        return
      }
      setDemoTasks((prev) => applyDemoBatchAction(prev, action, ids))
      setSelectedTaskIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
      batchBusyRef.current = false
      setBatchProgress(null)
      toast(`演示模式：${BATCH_ACTION_DONE[action]} ${ids.length} 个任务（仅本地）`, 'info')
      return
    }

    requestId.current += 1
    requestRef.current?.abort()

    const succeededIds = new Set<string>()
    const failures: BatchFailureItem[] = []
    let requestFailed = false

    try {
      const result: ApiBatchTaskResultSet = await batchTaskAction({ action, ids })
      if (!mountedRef.current) return
      for (const item of result.results) {
        if (item.ok) {
          succeededIds.add(item.id)
        } else {
          failures.push({
            id: item.id,
            title: titles.get(item.id) ?? item.id,
            code: item.code ?? null,
            message: batchFailureMessage(item),
          })
        }
      }
      applyBatchSuccesses(action, succeededIds)
      setBatchProgress({ done: ids.length, total: ids.length })
    } catch (error) {
      requestFailed = true
      if (mountedRef.current) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          void refreshAuth()
        }
        toast(`批量操作失败：${apiErrorMessage(error)}；部分操作可能已生效`, 'info')
      }
    } finally {
      batchBusyRef.current = false
      if (mountedRef.current) {
        setBatchProgress(null)
        const failureIds = new Set(failures.map((item) => item.id))
        const processedIds = new Set([...succeededIds, ...failureIds])
        setSelectedTaskIdsState((prev) => {
          const next = new Set<string>()
          for (const id of prev.ids) {
            if (!requestedIdSet.has(id)) {
              next.add(id)
            } else if (failureIds.has(id)) {
              next.add(id)
            } else if (requestFailed && !processedIds.has(id)) {
              next.add(id)
            }
          }
          return { ...prev, ids: next }
        })
        if (failures.length > 0) {
          setBatchFailureReport({ action, total: ids.length, failures })
        } else if (!requestFailed) {
          toast(`${BATCH_ACTION_DONE[action]} ${ids.length} 个任务`)
        }
        void refresh()
      }
    }
  }

  const handleBatchAction = (action: ApiBatchTaskAction) => {
    if (batchBusyRef.current || selectedCount === 0) return
    if (action === 'delete') {
      setBatchDeleteOpen(true)
      return
    }
    const ids = selectedVisibleTasks
      .filter((task) => batchActionApplies(task, action))
      .map((task) => task.id)
    if (ids.length === 0) return
    void executeBatch(action, ids)
  }

  const confirmBatchDelete = () => {
    if (batchBusyRef.current) return
    const ids = selectedVisibleTasks.map((task) => task.id)
    if (ids.length === 0) {
      setBatchDeleteOpen(false)
      return
    }
    void executeBatch('delete', ids)
  }

  const confirmDeleteTask = async () => {
    if (!taskDeleteTarget) return
    const target = taskDeleteTarget
    if (source !== 'api') {
      if (!DEMO_MODE) {
        apiUnavailable()
        return
      }
      setDemoTasks((prev) => prev.filter((task) => task.id !== target.id))
      setTaskDeleteTarget(null)
      toast('任务已删除')
      return
    }
    setTaskDeleteBusy(true)
    try {
      await deleteTask(target.id)
      deletedTaskIds.current.add(target.id)
      pauseOverrides.current.delete(target.id)
      setApiTasks((prev) => prev.filter((task) => task.id !== target.id))
      setTaskDeleteTarget(null)
      toast('任务已删除')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setTaskDeleteBusy(false)
    }
  }

  const activeCount =
    source === 'api' && stats
      ? (
          ['QUEUED', 'SCRAPING', 'DOWNLOADING', 'IDENTIFYING', 'TRANSCODING'] as ApiTaskState[]
        ).reduce((sum, state) => sum + stats.byState[state], 0)
      : tasks.filter(
          (task) =>
            task.state !== 'seeding' &&
            task.state !== 'done' &&
            task.state !== 'failed' &&
            task.state !== 'needs_review',
        ).length
  const needsReviewCount =
    source === 'api'
      ? (stats?.byState.NEEDS_REVIEW ?? apiCandidates.length)
      : DEMO_MODE && demoCandidate
        ? 1
        : 0
  const readyCount =
    source === 'api'
      ? (stats?.byState.READY ?? 0) + (stats?.byState.SEEDING ?? 0)
      : DEMO_MODE
        ? 3
        : 0

  if (!DEMO_MODE && !isAdmin) {
    return (
      <div className="page manage-page">
        <header className="page-hero manage-hero">
          <div className="page-hero__index">MEDIA OPS / PIPELINE</div>
          <div className="page-hero__row">
            <div>
              <div className="eyebrow">Grab · Scrape · Transcode</div>
              <h1 className="page-hero__title">入库管理</h1>
              <p className="page-hero__desc">
                磁力链与 RSS 订阅进入下载器，自动识别番剧和集数，刮削元数据，再转成适合浏览器播放的
                HLS。
              </p>
            </div>
          </div>
        </header>
        <div className="empty-state panel manage-locked">
          <ShieldCheck size={28} />
          <h3>需要管理员登录</h3>
          <p>入库管理会直接操作下载器、订阅与媒体库，只对管理员开放。</p>
          <Link to="/login?from=/manage" className="btn btn--primary btn--sm">
            去登录
          </Link>
        </div>
        <Footer />
      </div>
    )
  }

  return (
    <div className="page manage-page">
      <header className="page-hero manage-hero">
        <div className="page-hero__index">MEDIA OPS / PIPELINE</div>
        <div className="page-hero__row">
          <div>
            <div className="eyebrow">Grab · Scrape · Transcode</div>
            <h1 className="page-hero__title">入库管理</h1>
            <p className="page-hero__desc">
              磁力链与 RSS 订阅进入下载器，自动识别番剧和集数，刮削元数据，再转成适合浏览器播放的
              HLS。整个流程无人值守。
            </p>
          </div>
          <div className="manage-hero__status">
            <span className="manage-hero__pulse">
              <i />{' '}
              {source === 'api'
                ? 'Worker API 已连接'
                : DEMO_MODE
                  ? 'Worker 演示'
                  : 'Worker API 不可用'}
            </span>
            <span className={cx('data-source', source === 'api' && 'is-api')}>
              {source === 'api'
                ? 'API 数据'
                : source === 'demo'
                  ? '演示数据'
                  : source === 'loading'
                    ? '加载中'
                    : 'API 不可用'}
            </span>
            <span>
              {source === 'api'
                ? (feeds[0]?.lastSync ?? '尚未同步')
                : DEMO_MODE
                  ? '上次同步 3 分钟前'
                  : '—'}
            </span>
          </div>
        </div>
      </header>

      <div className="manage-stats">
        <div className="manage-stat">
          <span className="manage-stat__icon">
            <HardDrive size={16} />
          </span>
          <div>
            <span>媒体库空间</span>
            <strong>
              {DEMO_MODE ? (
                <>
                  2.4 TB <small>/ 8 TB</small>
                </>
              ) : (
                <>
                  — <small>未接入</small>
                </>
              )}
            </strong>
          </div>
          <div className="manage-stat__bar">
            <span style={{ width: DEMO_MODE ? '31%' : '0%' }} />
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon">
            <Download size={16} />
          </span>
          <div>
            <span>队列任务</span>
            <strong>
              {activeCount} <small>个进行中</small>
            </strong>
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon">
            <Search size={16} />
          </span>
          <div>
            <span>待确认匹配</span>
            <strong>
              {needsReviewCount} <small>个低置信度</small>
            </strong>
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon">
            <Activity size={16} />
          </span>
          <div>
            <span>已完成入库</span>
            <strong>
              {readyCount} <small>话</small>
            </strong>
          </div>
        </div>
      </div>

      {source === 'api' && (
        <section className="system-panel panel">
          <div className="system-panel__head">
            <div>
              <span className="eyebrow">Observability</span>
              <h2>系统状态</h2>
            </div>
            <span className={cx('system-pill', systemStatus?.worker.online && 'is-online')}>
              <i />
              {systemStatus
                ? systemStatus.worker.online
                  ? 'Worker 在线'
                  : 'Worker 离线'
                : '状态不可用'}
            </span>
          </div>
          <div className="system-grid">
            <div className="system-metric">
              <span>下载队列</span>
              <strong>
                {systemStatus
                  ? `${systemStatus.queues.acquisition.active} 进行 / ${systemStatus.queues.acquisition.wait} 等待`
                  : '—'}
              </strong>
              <small>
                {systemStatus ? `${systemStatus.queues.acquisition.failed} 失败` : 'API 不可用'}
              </small>
            </div>
            <div className="system-metric">
              <span>任务状态</span>
              <strong>{systemStatus ? `${systemStatus.tasks.total} 个任务` : '—'}</strong>
              <small>
                {systemStatus
                  ? `${systemStatus.tasks.byState.FAILED} 失败 · ${systemStatus.tasks.timedOut} 超时`
                  : '—'}
              </small>
            </div>
            <div className="system-metric">
              <span>下载状态</span>
              <strong>
                {downloads && !downloads.stale
                  ? `${downloads.downloading} 下载 / ${downloads.queued} 等待`
                  : '—'}
              </strong>
              <small>
                {downloads && !downloads.stale
                  ? `${downloads.stalled} 阻塞 · ${downloads.paused} 暂停`
                  : 'qB 状态不可用'}
              </small>
            </div>
            <div className="system-metric">
              <span>服务依赖</span>
              <strong>
                {systemStatus
                  ? `${systemStatus.database.ok ? 'DB OK' : 'DB DOWN'} · ${
                      systemStatus.redis.ok ? 'Redis OK' : 'Redis DOWN'
                    }`
                  : '—'}
              </strong>
              <small>
                {systemStatus
                  ? `DB ${systemStatus.database.latencyMs}ms · Redis ${systemStatus.redis.latencyMs}ms`
                  : '—'}
              </small>
            </div>
            <div className="system-metric">
              <span>Worker 心跳</span>
              <strong>
                {systemStatus?.worker.heartbeat
                  ? `${systemStatus.worker.heartbeat.jobsCompleted} 完成 / ${systemStatus.worker.heartbeat.jobsFailed} 失败`
                  : '—'}
              </strong>
              <small>
                {systemStatus?.worker.ageMs != null
                  ? `${Math.round(systemStatus.worker.ageMs / 1_000)} 秒前`
                  : '无心跳'}
              </small>
            </div>
            <div className="system-metric">
              <span>API</span>
              <strong>{systemStatus ? `运行 ${uptimeLabel(systemStatus.uptimeSec)}` : '—'}</strong>
              <small>
                {systemStatus
                  ? `RSS ${systemStatus.queues.maintenance.active} 进行 · ${systemStatus.queues.maintenance.wait} 等待`
                  : '—'}
              </small>
            </div>
          </div>
        </section>
      )}

      <div className="manage-top">
        <section className="magnet-card panel">
          <div className="magnet-card__head">
            <div>
              <span className="eyebrow">Add source</span>
              <h2>添加磁力链</h2>
            </div>
            <span className="magnet-card__engine">
              <Terminal size={11} /> qBittorrent WebAPI
            </span>
          </div>
          <div className="magnet-input">
            <Magnet size={18} />
            <input
              value={magnet}
              placeholder={
                isAdmin
                  ? 'magnet:?xt=urn:btih:…（后端当前只接受磁力链）'
                  : 'magnet:?xt=urn:btih:… 或 https://… .torrent'
              }
              onChange={(event) => setMagnet(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addMagnet()
              }}
              aria-label="磁力链接"
            />
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={addMagnet}
              disabled={!magnet.trim()}
            >
              <Plus size={13} /> 加入队列
            </button>
          </div>
          <p className="magnet-card__hint">
            提交后自动：读取 infohash → 去重 → 下载 → 启发式识别集数 → ffmpeg 生成 HLS → Bangumi
            刮削。 单条番剧通常 3–8 分钟完成入库。
          </p>
          <div className="magnet-card__foot">
            <span>
              <ShieldCheck size={12} /> 仅接受私网白名单来源
            </span>
            <button type="button" onClick={() => void syncRss()} disabled={rssSyncing}>
              <RefreshCw size={12} /> {rssSyncing ? '同步中…' : '从 RSS 同步'}
            </button>
          </div>
        </section>

        <section className="scrape-card panel">
          <div className="scrape-card__head">
            <div>
              <span className="eyebrow">Auto match</span>
              <h2>自动刮削</h2>
            </div>
            <Wand2 size={16} />
          </div>
          {candidate ? (
            <>
              <div className="scrape-file">
                <FileVideo size={14} />
                <span>{candidate.fileName}</span>
              </div>
              <div className="scrape-match">
                {candidateAnime ? (
                  <img src={candidateAnime.cover} alt="" />
                ) : (
                  <span className="scrape-match__placeholder">
                    <FileVideo size={16} />
                  </span>
                )}
                <div>
                  <span>匹配到</span>
                  <strong>{candidateAnime?.title ?? '待匹配番剧'}</strong>
                  <small>{candidate.source}</small>
                </div>
                <div className="scrape-confidence">
                  <span>{candidate.confidence}%</span>
                  <small>置信度</small>
                </div>
              </div>
              {source === 'api' && (
                <div className="scrape-review-fields">
                  <label>
                    <span>目标番剧</span>
                    <select
                      className="input"
                      value={taskReviewAnimeId}
                      onChange={(event) => setTaskReviewAnimeId(event.target.value)}
                      aria-label="选择目标番剧"
                    >
                      <option value="">选择番剧</option>
                      {taskReviewAnimeId &&
                        !items.some((anime) => apiIdFor(anime.slug) === taskReviewAnimeId) && (
                          <option value={taskReviewAnimeId}>已导入条目</option>
                        )}
                      {items.map((anime) => {
                        const id = apiIdFor(anime.slug)
                        return id ? (
                          <option key={anime.slug} value={id}>
                            {anime.title}
                          </option>
                        ) : null
                      })}
                    </select>
                  </label>
                  <label>
                    <span>目标集数</span>
                    <input
                      className="input"
                      type="number"
                      min="1"
                      step="0.5"
                      value={taskReviewEpisode}
                      onChange={(event) => setTaskReviewEpisode(event.target.value)}
                      aria-label="填写目标集数"
                    />
                  </label>
                </div>
              )}
              <div className="scrape-actions">
                <button type="button" className="btn btn--ghost btn--sm" onClick={ignoreCandidate}>
                  <X size={13} /> 忽略
                </button>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => void confirmCandidate()}
                >
                  <Check size={13} /> 确认匹配
                </button>
              </div>
            </>
          ) : (
            <div className="scrape-empty">
              <CheckCircle2 size={22} />
              <strong>全部匹配完成</strong>
              <span>队列里没有待确认的条目。</span>
            </div>
          )}
        </section>
      </div>

      <section className="task-panel panel">
        <div className="task-panel__head">
          <div>
            <span className="eyebrow">Transfers</span>
            <h2>任务队列</h2>
          </div>
          <span className="task-panel__meta">
            <Server size={12} /> {DEMO_MODE ? '4 个 worker · CPU 32%' : 'Worker 队列'}
          </span>
        </div>
        <div className="task-panel__controls">
          <div className="task-filter" role="group" aria-label="任务队列筛选">
            <button
              type="button"
              className={cx('task-filter__option', taskQueueView === 'pending' && 'is-active')}
              aria-pressed={taskQueueView === 'pending'}
              onClick={() => changeTaskQueueView('pending')}
            >
              未完成
              <span className="task-filter__count">{pendingTasks.length}</span>
            </button>
            <button
              type="button"
              className={cx('task-filter__option', taskQueueView === 'ingested' && 'is-active')}
              aria-pressed={taskQueueView === 'ingested'}
              onClick={() => changeTaskQueueView('ingested')}
            >
              已入库
              <span className="task-filter__count">{ingestedTasks.length}</span>
            </button>
          </div>
          <button
            type="button"
            className={cx('task-batch-toggle', batchMode && 'is-active')}
            aria-pressed={batchMode}
            onClick={toggleBatchMode}
            disabled={batchBusy}
          >
            <ListChecks size={14} />
            批量选择
          </button>
        </div>
        {batchMode && (
          <div className="batch-bar" role="group" aria-label="批量任务操作">
            <div className="batch-bar__head">
              <label className="batch-bar__all">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  disabled={batchBusy || pagedTasks.length === 0}
                />
                全选当前页
              </label>
              <span className="batch-bar__count" aria-live="polite">
                已选 {selectedCount} / 共 {pagedTasks.length}
              </span>
              {source !== 'api' && DEMO_MODE && (
                <span className="batch-bar__demo">演示模式：批量操作仅修改本地任务</span>
              )}
              {batchBusy && batchProgress && (
                <span className="batch-bar__progress" role="status" aria-live="polite">
                  <Loader2 size={13} className="spin" />
                  处理中 {batchProgress.done} / {batchProgress.total}
                </span>
              )}
            </div>
            <div className="batch-actions">
              {batchActionOptions.length === 0 ? (
                <span className="batch-actions__hint">选择任务后可执行批量操作</span>
              ) : (
                batchActionOptions.map((option) => {
                  const Icon = option.icon
                  return (
                    <button
                      key={option.action}
                      type="button"
                      className={cx('batch-action', option.action === 'delete' && 'is-danger')}
                      aria-label={`批量${option.label} ${option.count} 个任务`}
                      disabled={batchBusy}
                      onClick={() => handleBatchAction(option.action)}
                    >
                      <Icon size={13} />
                      {option.label}
                      <span className="batch-action__count">{option.count}</span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        )}
        <div className="task-list">
          {pagedTasks.map((task) => {
            const anime = task.animeSlug
              ? items.find((item) => item.slug === task.animeSlug)
              : undefined
            const downloadState = task.downloadState
            // qBittorrent state is authoritative while the task is in the
            // download phase; pipeline states keep their existing labels.
            const hasTorrent = Boolean(task.torrentState) && !task.downloadStale
            const paused = downloadState
              ? downloadState === 'paused'
              : Boolean(task.paused) && task.state === 'downloading'
            const pausable =
              hasTorrent &&
              (downloadState
                ? ['downloading', 'queued', 'stalled', 'seeding'].includes(downloadState)
                : task.state === 'downloading')
            const controlBusy = Boolean(taskControlBusy[task.id])
            const isRetryable = task.state === 'failed' || task.state === 'needs_review'
            const canPause = !paused && pausable
            const canResume = paused
            const canStart = !paused && Boolean(task.canStart)
            const selected = selectedTaskIds.has(task.id)
            const stateLabel = task.timedOut
              ? '超时'
              : task.stalled
                ? '下载阻塞'
                : paused
                  ? '已暂停'
                  : downloadState
                    ? DOWNLOAD_STATE_LABEL[downloadState]
                    : STATE_LABEL[task.state]
            return (
              <article key={task.id} className={cx('task-row', selected && 'is-selected')}>
                {batchMode && (
                  <label className="task-row__checkbox">
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleTaskSelection(task.id)}
                      disabled={batchBusy}
                      aria-label={`选择任务：${task.title}`}
                    />
                  </label>
                )}
                <div className="task-row__cover">
                  {anime ? <img src={anime.cover} alt="" /> : <Magnet size={18} />}
                </div>
                <div className="task-row__main">
                  <div className="task-row__top">
                    <strong>{task.title}</strong>
                    <span
                      className={cx(
                        'task-state',
                        `is-${task.state}`,
                        downloadState && `is-${downloadState}`,
                        task.timedOut && 'is-timeout',
                        task.stalled && 'is-stalled',
                        paused && !task.timedOut && !task.stalled && 'is-paused',
                      )}
                    >
                      {task.timedOut || task.stalled || downloadState === 'queued' ? (
                        <Clock3 size={10} />
                      ) : paused ? (
                        <Pause size={10} />
                      ) : downloadState === 'downloading' ? (
                        <Download size={10} />
                      ) : downloadState === 'seeding' ? (
                        <Check size={10} />
                      ) : downloadState === 'checking' ? (
                        <RefreshCw size={10} />
                      ) : downloadState === 'error' ? (
                        <X size={10} />
                      ) : (
                        <>
                          {task.state === 'identifying' && <Search size={10} />}
                          {task.state === 'downloading' && <Download size={10} />}
                          {task.state === 'transcoding' && <FileVideo size={10} />}
                          {task.state === 'seeding' && <Check size={10} />}
                          {task.state === 'scraping' && <Search size={10} />}
                        </>
                      )}
                      {stateLabel}
                    </span>
                  </div>
                  <div className="task-row__bar">
                    <span style={{ width: `${task.progress}%` }} />
                  </div>
                  <div className="task-row__meta">
                    <span>{task.detail}</span>
                    <span>
                      {task.speed && <em>{task.speed}</em>}
                      {task.eta && <> · {task.eta}</>}
                      {!task.speed && task.progress >= 100 && ' · 100%'}
                      {task.size !== '—' && <> · {task.size}</>}
                    </span>
                  </div>
                </div>
                <span className="task-row__percent">{Math.round(task.progress)}%</span>
                <div className="task-row__actions">
                  {canResume && (
                    <button
                      type="button"
                      className="task-row__action"
                      aria-label="继续任务"
                      disabled={controlBusy || batchBusy}
                      onClick={() => void runTaskControl(task, 'resume')}
                    >
                      <Play size={14} />
                    </button>
                  )}
                  {canStart && (
                    <button
                      type="button"
                      className="task-row__action"
                      aria-label="开始任务"
                      disabled={controlBusy || batchBusy}
                      onClick={() => void runTaskControl(task, 'start')}
                    >
                      <Play size={14} />
                    </button>
                  )}
                  {canPause && (
                    <button
                      type="button"
                      className="task-row__action"
                      aria-label="暂停任务"
                      disabled={controlBusy || batchBusy}
                      onClick={() => void runTaskControl(task, 'pause')}
                    >
                      <Pause size={14} />
                    </button>
                  )}
                  {isRetryable && (
                    <button
                      type="button"
                      className="task-row__action"
                      aria-label="重试任务"
                      disabled={controlBusy || batchBusy}
                      onClick={() => void runTaskControl(task, 'retry')}
                    >
                      <RotateCcw size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="task-row__action is-danger"
                    aria-label="删除任务"
                    disabled={controlBusy || batchBusy}
                    onClick={() => setTaskDeleteTarget(task)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            )
          })}
          {visibleTasks.length === 0 && (
            <div className="task-empty">
              {source === 'loading' ? (
                <RefreshCw size={22} />
              ) : source === 'unavailable' ? (
                <Server size={22} />
              ) : taskQueueView === 'ingested' ? (
                <Inbox size={22} />
              ) : (
                <CheckCircle2 size={22} />
              )}
              <strong>{taskEmpty.title}</strong>
              <span>{taskEmpty.detail}</span>
            </div>
          )}
        </div>
        <Pagination
          page={currentTaskPage}
          totalPages={taskTotalPages}
          ariaLabel="下载任务分页"
          info={`第 ${currentTaskPage} / ${Math.max(1, taskTotalPages)} 页 · 共 ${visibleTasks.length} 条`}
          className="task-pagination"
          disabled={batchBusy}
          onPageChange={changeTaskPage}
        />
      </section>

      <div className="manage-bottom">
        <section className="rss-panel panel">
          <div className="rss-panel__head">
            <div>
              <span className="eyebrow">Subscriptions</span>
              <h2>RSS 订阅</h2>
            </div>
            <span className="rss-panel__review">
              {reviewCount > 0 ? `${reviewCount} 条待审核` : '自动导入已开启'}
            </span>
          </div>

          <div className="rss-add" id="rss-add">
            <div className="rss-add__row">
              <input
                className="input"
                value={feedName}
                onChange={(event) => setFeedName(event.target.value)}
                placeholder="订阅名称，例如 Mikan 本季追番"
                aria-label="订阅名称"
              />
              <select
                className="input"
                value={feedKind}
                onChange={(event) => setFeedKind(event.target.value as ApiRssFeedKind)}
                aria-label="订阅类型"
              >
                <option value="AGGREGATE">聚合 RSS</option>
                <option value="SINGLE">单番 RSS</option>
              </select>
            </div>
            <div className="rss-add__row">
              <input
                className="input"
                value={feedUrl}
                onChange={(event) => setFeedUrl(event.target.value)}
                placeholder="https://mikanani.me/RSS/…"
                aria-label="RSS 地址"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => void addFeed()}
                disabled={feedSubmitting || !feedUrl.trim() || !isAdmin || source !== 'api'}
              >
                <Plus size={13} /> {feedSubmitting ? '添加中…' : '添加订阅'}
              </button>
            </div>
            <div className="rss-add__options">
              <label>
                <input
                  type="checkbox"
                  checked={feedAutoImport}
                  onChange={(event) => setFeedAutoImport(event.target.checked)}
                />
                自动导入/下载新条目
              </label>
              <label>
                集数偏移
                <input
                  className="input rss-add__offset"
                  type="number"
                  value={feedOffset}
                  onChange={(event) => setFeedOffset(event.target.value)}
                  aria-label="集数偏移"
                />
              </label>
              {feedKind === 'SINGLE' && (
                <label className="rss-add__bind">
                  绑定番剧
                  <select
                    className="input"
                    value={feedAnimeId}
                    onChange={(event) => setFeedAnimeId(event.target.value)}
                    aria-label="绑定番剧"
                  >
                    <option value="">自动匹配</option>
                    {items.map((anime) => {
                      const id = apiIdFor(anime.slug)
                      return id ? (
                        <option key={anime.slug} value={id}>
                          {anime.title}
                        </option>
                      ) : null
                    })}
                  </select>
                </label>
              )}
            </div>
          </div>

          <div className="rss-list">
            {feeds.map((feed) => (
              <div key={feed.id} className="rss-row">
                <span className={cx('rss-row__icon', !feed.active && 'is-off')}>
                  <Rss size={14} />
                </span>
                <div className="rss-row__body">
                  <strong>{feed.name}</strong>
                  <span>{maskedFeedUrl(feed.url)}</span>
                </div>
                <div className="rss-row__meta">
                  <span>
                    {feed.kind === 'SINGLE' ? '单番' : '聚合'} ·{' '}
                    {feed.autoImport ? '自动' : '仅匹配'}
                  </span>
                  <small>{feed.lastError ?? feed.lastSync}</small>
                </div>
                <span className={cx('rss-row__status', feed.active ? 'is-on' : 'is-off')}>
                  {feed.active ? '订阅中' : '已暂停'}
                </span>
                <button
                  type="button"
                  className="rss-row__toggle"
                  onClick={() => void toggleFeed(feed)}
                  disabled={feedToggling === feed.id}
                >
                  {feedToggling === feed.id ? '…' : feed.active ? '暂停' : '启用'}
                </button>
                <div className="rss-row__actions">
                  {source === 'api' && (
                    <>
                      <button
                        type="button"
                        className="rss-row__action"
                        aria-label={`编辑订阅 ${feed.name}`}
                        onClick={() => openFeedEdit(feed)}
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        type="button"
                        className="rss-row__action is-danger"
                        aria-label={`删除订阅 ${feed.name}`}
                        onClick={() => setDeleteTarget(feed)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
            {feeds.length === 0 && (
              <div className="rss-empty">
                <Rss size={18} />
                <span>还没有订阅。添加 Mikan RSS 后，同步任务会在这里显示。</span>
              </div>
            )}
          </div>

          {rssReview.length > 0 && (
            <div className="rss-review">
              <div className="rss-review__head">
                <strong>待审核 RSS 条目</strong>
                <span>{reviewCount}</span>
              </div>
              {rssReview.map((item) => {
                const binding = reviewBindings[item.id] ?? {
                  animeId: item.animeId ?? '',
                  episode: item.episode != null ? String(item.episode) : '',
                }
                const bindingMissing =
                  Boolean(binding.animeId) &&
                  !items.some((anime) => apiIdFor(anime.slug) === binding.animeId)
                const offsetPreview =
                  item.episode != null &&
                  binding.episode.trim() !== '' &&
                  Number.isFinite(Number(binding.episode))
                    ? Number(binding.episode) - item.episode
                    : null
                const canRememberOffset = offsetPreview != null && offsetPreview < 0
                return (
                  <div className="rss-review__item" key={item.id}>
                    <div className="rss-review__row">
                      <div className="rss-review__meta">
                        <strong>{item.parsedTitle ?? item.title}</strong>
                        <span>{item.title}</span>
                        <small>{item.error}</small>
                      </div>
                      <select
                        className="input"
                        value={binding.animeId}
                        onChange={(event) =>
                          setReviewBindings((prev) => ({
                            ...prev,
                            [item.id]: { ...binding, animeId: event.target.value },
                          }))
                        }
                        aria-label={`为 ${item.title} 选择番剧`}
                      >
                        <option value="">选择番剧</option>
                        {bindingMissing && <option value={binding.animeId}>已导入条目</option>}
                        {items.map((anime) => {
                          const id = apiIdFor(anime.slug)
                          return id ? (
                            <option key={anime.slug} value={id}>
                              {anime.title}
                            </option>
                          ) : null
                        })}
                      </select>
                      <input
                        className="input rss-review__episode"
                        type="number"
                        min="1"
                        step="0.5"
                        value={binding.episode}
                        onChange={(event) =>
                          setReviewBindings((prev) => ({
                            ...prev,
                            [item.id]: { ...binding, episode: event.target.value },
                          }))
                        }
                        aria-label={`为 ${item.title} 填写集数`}
                      />
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        onClick={() => void bindReviewItem(item)}
                        disabled={reviewBusy === item.id}
                      >
                        绑定
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => void ignoreReviewItem(item)}
                        disabled={reviewBusy === item.id}
                      >
                        忽略
                      </button>
                    </div>

                    <div className="rss-review__tools">
                      <label
                        className="rss-review__remember"
                        title="把源集数到目标集数的偏移保存到所选番剧，后续同标题资源会自动换算"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(reviewRememberOffsets[item.id])}
                          onChange={(event) =>
                            setReviewRememberOffsets((prev) => ({
                              ...prev,
                              [item.id]: event.target.checked,
                            }))
                          }
                          disabled={!canRememberOffset}
                        />
                        记住偏移
                        {canRememberOffset
                          ? `（${item.episode} → ${binding.episode}）`
                          : item.episode == null
                            ? '（缺少源集数）'
                            : '（目标集数需小于源集数）'}
                      </label>
                      <button
                        type="button"
                        className="rss-review__search-toggle"
                        onClick={() => toggleBangumiSearch(item)}
                      >
                        <Search size={11} />
                        {bangumiSearchFor === item.id
                          ? '收起 Bangumi 搜索'
                          : '本地没有？搜索 Bangumi 导入'}
                      </button>
                    </div>

                    {bangumiSearchFor === item.id && (
                      <div className="rss-review__search">
                        <form
                          className="rss-review__search-form"
                          onSubmit={(event) => {
                            event.preventDefault()
                            void runBangumiSearch(bangumiQuery)
                          }}
                        >
                          <input
                            className="input"
                            value={bangumiQuery}
                            onChange={(event) => setBangumiQuery(event.target.value)}
                            placeholder="输入番名搜索 Bangumi"
                            aria-label="搜索 Bangumi 条目"
                          />
                          <button
                            type="submit"
                            className="btn btn--ghost btn--sm"
                            disabled={bangumiSearching || !bangumiQuery.trim()}
                          >
                            {bangumiSearching ? '搜索中…' : '搜索'}
                          </button>
                        </form>

                        {bangumiError && (
                          <p className="rss-review__error" role="status">
                            {bangumiError}
                          </p>
                        )}

                        {bangumiResults.length > 0 && (
                          <div className="bangumi-results">
                            {bangumiResults.map((result) => {
                              const image = safeBangumiImage(result.image)
                              return (
                                <div className="bangumi-result" key={result.bangumiId}>
                                  {image ? (
                                    <img src={image} alt="" loading="lazy" />
                                  ) : (
                                    <span className="bangumi-result__image">
                                      <Search size={14} />
                                    </span>
                                  )}
                                  <div className="bangumi-result__body">
                                    <strong>{result.nameCn || result.name}</strong>
                                    <span>
                                      {result.name}
                                      {result.year ? ` · ${result.year}` : ''}
                                      {result.episodes ? ` · ${result.episodes} 话` : ''}
                                    </span>
                                  </div>
                                  <span className="bangumi-result__rating">
                                    {result.rating ? result.rating.toFixed(1) : '—'}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn--primary btn--sm"
                                    onClick={() => void chooseBangumiResult(item, result)}
                                    disabled={bangumiImporting !== null}
                                  >
                                    {result.imported
                                      ? '选择'
                                      : bangumiImporting === result.bangumiId
                                        ? '导入中…'
                                        : '导入并选择'}
                                  </button>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>

        <section className="pipeline-panel panel">
          <div className="pipeline-panel__head">
            <div>
              <span className="eyebrow">How it works</span>
              <h2>一条磁力链的旅程</h2>
            </div>
            <Database size={16} />
          </div>
          <div className="pipeline">
            {[
              {
                icon: Magnet,
                title: '解析 infohash',
                desc: 'DHT / Tracker 获取元数据，重复任务直接跳过。',
              },
              {
                icon: Download,
                title: 'qBittorrent 下载',
                desc: '分类保存到 /downloads，完成后触发 worker。',
              },
              {
                icon: Sparkles,
                title: '文件名识别',
                desc: '启发式提取番名、季度、集数、字幕组与分辨率。',
              },
              {
                icon: FileVideo,
                title: 'ffprobe + 转码',
                desc: '生成单档 HLS 与 WebVTT 字幕；缩略图字段预留。',
              },
              {
                icon: Database,
                title: 'Bangumi 刮削',
                desc: '匹配条目、缓存封面、写入排期与分集标题。',
              },
            ].map((step, index) => {
              const Icon = step.icon
              return (
                <div key={step.title} className="pipeline-step">
                  <span className="pipeline-step__index">0{index + 1}</span>
                  <span className="pipeline-step__icon">
                    <Icon size={14} />
                  </span>
                  <div>
                    <strong>{step.title}</strong>
                    <p>{step.desc}</p>
                  </div>
                  {index < 4 && <ChevronRight size={13} className="pipeline-step__arrow" />}
                </div>
              )
            })}
          </div>
          <div className="pipeline-panel__link">
            <Clock3 size={12} /> 定时任务：每 15 分钟扫描 RSS · 目录刷新每日 03:30
          </div>
        </section>
      </div>

      <div className="demo-note">
        <Terminal size={15} />
        <p>
          <strong>
            {source === 'api'
              ? '任务与订阅来自后端 API。'
              : DEMO_MODE
                ? '这是入库工作流的 UI 原型。'
                : '后端管理 API 不可用，页面不显示演示任务。'}
          </strong>
          真实的下载、转码与刮削由独立的 worker 进程执行（qBittorrent + ffmpeg + Bangumi API），
          前端只负责提交任务和展示状态。详细设计见 <code>docs/ARCHITECTURE.md</code>。
        </p>
        <span className="demo-note__arrow">
          <ArrowRight size={14} />
        </span>
      </div>

      <Modal
        open={Boolean(editingFeed)}
        onClose={closeFeedEdit}
        title="编辑 RSS 订阅"
        subtitle={editingFeed?.name}
        width={560}
      >
        <div className="feed-editor">
          <div className="field-row">
            <div className="field">
              <label className="field__label" htmlFor="feed-edit-name">
                订阅名称
              </label>
              <input
                id="feed-edit-name"
                className="input"
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                maxLength={100}
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="feed-edit-kind">
                订阅类型
              </label>
              <select
                id="feed-edit-kind"
                className="select"
                value={editKind}
                onChange={(event) => setEditKind(event.target.value as ApiRssFeedKind)}
              >
                <option value="AGGREGATE">聚合 RSS</option>
                <option value="SINGLE">单番 RSS</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="feed-edit-url">
              RSS 地址
            </label>
            <input
              id="feed-edit-url"
              className="input"
              value={editUrl}
              onChange={(event) => setEditUrl(event.target.value)}
              placeholder={maskedFeedUrl(editingFeed?.url ?? '')}
              autoComplete="off"
              spellCheck={false}
            />
            <small className="field__hint">留空保持不变；填写新地址才会替换。</small>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="feed-edit-anime">
              绑定番剧（可选）
            </label>
            <select
              id="feed-edit-anime"
              className="select"
              value={editAnimeId}
              onChange={(event) => setEditAnimeId(event.target.value)}
            >
              <option value="">自动匹配</option>
              {items.map((anime) => {
                const id = apiIdFor(anime.slug)
                return id ? (
                  <option key={anime.slug} value={id}>
                    {anime.title}
                  </option>
                ) : null
              })}
            </select>
          </div>

          <div className="feed-editor__options">
            <label>
              <input
                type="checkbox"
                checked={editActive}
                onChange={(event) => setEditActive(event.target.checked)}
              />
              启用订阅
            </label>
            <label>
              <input
                type="checkbox"
                checked={editAutoImport}
                onChange={(event) => setEditAutoImport(event.target.checked)}
              />
              自动导入/下载新条目
            </label>
            <label>
              集数偏移
              <input
                className="input feed-editor__offset"
                type="number"
                min="-100"
                max="100"
                value={editOffset}
                onChange={(event) => setEditOffset(event.target.value)}
                aria-label="编辑集数偏移"
              />
            </label>
          </div>

          <div className="modal__actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={closeFeedEdit}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void saveFeedEdit()}
              disabled={editSaving}
            >
              {editSaving ? '保存中…' : '保存修改'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null)
        }}
        title="删除 RSS 订阅"
        width={430}
      >
        <p className="feed-delete-text">
          确定删除《{deleteTarget?.name}》吗？已创建的下载任务不会被删除，但后续同步不会继续。
        </p>
        <div className="modal__actions">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setDeleteTarget(null)}
            disabled={deleteBusy}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => void confirmDeleteFeed()}
            disabled={deleteBusy}
          >
            {deleteBusy ? '删除中…' : '删除订阅'}
          </button>
        </div>
      </Modal>

      <Modal
        open={Boolean(taskDeleteTarget)}
        onClose={() => {
          if (!taskDeleteBusy) setTaskDeleteTarget(null)
        }}
        title="删除下载任务"
        width={430}
      >
        <p className="task-delete-text">
          删除《{taskDeleteTarget?.title}》后，任务记录与 qBittorrent 中的对应条目会被移除，
          已下载的文件不会被删除。
        </p>
        <div className="modal__actions">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setTaskDeleteTarget(null)}
            disabled={taskDeleteBusy}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => void confirmDeleteTask()}
            disabled={taskDeleteBusy}
          >
            {taskDeleteBusy ? '删除中…' : '删除任务'}
          </button>
        </div>
      </Modal>

      <Modal
        open={batchDeleteOpen}
        onClose={() => {
          if (!batchBusy) setBatchDeleteOpen(false)
        }}
        title="删除选中的下载任务"
        width={460}
      >
        <div className="batch-confirm">
          <p className="task-delete-text">即将删除已选的 {selectedCount} 个任务：</p>
          <ul className="batch-confirm__list">
            {selectedVisibleTasks.slice(0, 5).map((task) => (
              <li key={task.id}>{task.title}</li>
            ))}
            {selectedCount > 5 && (
              <li className="batch-confirm__more">…等 {selectedCount} 个任务</li>
            )}
          </ul>
          <p className="batch-confirm__note">从 qBittorrent 移除种子，保留已下载文件，不可撤销。</p>
        </div>
        <div className="modal__actions">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setBatchDeleteOpen(false)}
            disabled={batchBusy}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => confirmBatchDelete()}
            disabled={batchBusy || selectedCount === 0}
          >
            {batchBusy ? '删除中…' : '删除任务'}
          </button>
        </div>
      </Modal>

      <Modal
        open={Boolean(batchFailureReport)}
        onClose={() => setBatchFailureReport(null)}
        title="部分任务未完成"
        subtitle={
          batchFailureReport
            ? `${batchFailureReport.failures.length} / ${batchFailureReport.total} 个任务${BATCH_ACTION_LABEL[batchFailureReport.action]}失败`
            : undefined
        }
        width={520}
      >
        {batchFailureReport && (
          <div className="batch-result">
            <div className="batch-result__summary">
              <AlertTriangle size={16} />
              <p>失败任务仍保持选中。成功任务已生效，不会自动重试。</p>
            </div>
            <ul className="batch-result__list">
              {batchFailureReport.failures.map((failure) => (
                <li key={failure.id}>
                  <div>
                    <strong>{failure.title}</strong>
                    <span>{failure.message}</span>
                  </div>
                  <small>{failure.code ?? 'INTERNAL'}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="modal__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => setBatchFailureReport(null)}
          >
            知道了
          </button>
        </div>
      </Modal>

      <Footer />
    </div>
  )
}
