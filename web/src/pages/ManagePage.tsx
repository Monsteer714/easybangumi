import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Database,
  Download,
  FileVideo,
  HardDrive,
  Magnet,
  Pause,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wand2,
  X,
} from 'lucide-react'
import { Footer } from '../components/Footer'
import { ApiError } from '../api/client'
import {
  bindRssItem,
  confirmMatch,
  createFeed,
  createMagnet,
  getAcquisitionStats,
  getRssSyncJob,
  ignoreRssItem,
  listFeeds,
  listRssItems,
  listTasks,
  retryTask,
  syncFeeds,
  updateFeed,
} from '../api/admin'
import type {
  ApiAcquisitionStats,
  ApiDownloadTask,
  ApiRssFeed,
  ApiRssFeedKind,
  ApiRssItem,
  ApiTaskState,
} from '../api/types'
import { useAuth } from '../context/AuthContext'
import { useCatalog } from '../context/CatalogContext'
import { initialTasks, rssFeeds, scrapeCandidates } from '../data/mock'
import { useToast } from '../context/ToastContext'
import type { DownloadTask, ScrapeCandidate } from '../types'
import { cx, relativeTime } from '../lib/format'

const STATE_LABEL: Record<DownloadTask['state'], string> = {
  scraping: '解析中',
  downloading: '下载中',
  transcoding: '转码中',
  seeding: '做种中',
  done: '已完成',
  failed: '失败',
  needs_review: '待确认',
}

const API_STATE_MAP: Record<ApiTaskState, DownloadTask['state']> = {
  QUEUED: 'scraping',
  SCRAPING: 'scraping',
  DOWNLOADING: 'downloading',
  IDENTIFYING: 'downloading',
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

function mapApiTask(task: ApiDownloadTask): DownloadTask {
  const speedBps = task.speedBps === null ? null : Number(task.speedBps)
  return {
    id: task.id,
    title: task.title || task.fileName || task.id,
    animeSlug: null,
    kind: task.magnet ? 'magnet' : 'rss',
    state: API_STATE_MAP[task.state],
    progress: task.progress,
    detail:
      task.error ??
      (task.state === 'NEEDS_REVIEW'
        ? '识别完成，等待人工确认'
        : task.state === 'READY'
          ? '入库完成'
          : task.state === 'SEEDING'
            ? '已入库，正在做种'
            : 'Worker 处理中'),
    size: '—',
    speed:
      speedBps && Number.isFinite(speedBps) && speedBps > 0
        ? `${(speedBps / 1_000_000).toFixed(1)} MB/s`
        : undefined,
    eta:
      task.etaSec && task.etaSec > 0 && task.etaSec < 86_400
        ? `约 ${Math.max(1, Math.ceil(task.etaSec / 60))} 分钟`
        : undefined,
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
    if (url.searchParams.has('token')) url.searchParams.set('token', '••••••')
    return url.toString()
  } catch {
    return raw
  }
}

export function ManagePage() {
  const { toast } = useToast()
  const { user, refresh: refreshAuth } = useAuth()
  const { items, apiIdFor } = useCatalog()
  const isAdmin = user?.role === 'ADMIN'
  const [demoTasks, setDemoTasks] = useState<DownloadTask[]>(initialTasks)
  const [apiTasks, setApiTasks] = useState<ApiDownloadTask[]>([])
  const [feeds, setFeeds] = useState<FeedView[]>(() => demoFeedViews())
  const [stats, setStats] = useState<ApiAcquisitionStats | null>(null)
  const [reviewCount, setReviewCount] = useState(0)
  const [rssReview, setRssReview] = useState<ApiRssItem[]>([])
  const [reviewBindings, setReviewBindings] = useState<
    Record<string, { animeId: string; episode: string }>
  >({})
  const [reviewBusy, setReviewBusy] = useState<string | null>(null)
  const [source, setSource] = useState<'demo' | 'api'>('demo')
  const [magnet, setMagnet] = useState('')
  const [feedName, setFeedName] = useState('')
  const [feedUrl, setFeedUrl] = useState('')
  const [feedKind, setFeedKind] = useState<ApiRssFeedKind>('AGGREGATE')
  const [feedAnimeId, setFeedAnimeId] = useState('')
  const [feedAutoImport, setFeedAutoImport] = useState(true)
  const [feedOffset, setFeedOffset] = useState('0')
  const [feedSubmitting, setFeedSubmitting] = useState(false)
  const [feedToggling, setFeedToggling] = useState<string | null>(null)
  const [rssSyncing, setRssSyncing] = useState(false)
  const [demoCandidate, setDemoCandidate] = useState<ScrapeCandidate | null>(
    scrapeCandidates[0] ?? null,
  )
  const counter = useRef(0)
  const requestRef = useRef<AbortController | null>(null)
  const requestId = useRef(0)
  const mountedRef = useRef(true)
  const isAdminRef = useRef(isAdmin)
  isAdminRef.current = isAdmin

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestId.current += 1
      requestRef.current?.abort()
    }
  }, [])

  const clearApiData = useCallback(() => {
    setApiTasks([])
    setStats(null)
    setReviewCount(0)
    setRssReview([])
    setFeeds(demoFeedViews())
  }, [])

  const refresh = useCallback(async () => {
    if (!mountedRef.current) return
    if (!isAdminRef.current) {
      setSource('demo')
      clearApiData()
      return
    }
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
        return items
      }
      const [taskItems, feedResult, statsResult, reviewResult] = await Promise.all([
        loadTasks(),
        listFeeds(controller.signal),
        getAcquisitionStats(controller.signal),
        listRssItems({ state: 'NEEDS_REVIEW', pageSize: 20 }, controller.signal),
      ])
      if (!mountedRef.current || id !== requestId.current || !isAdminRef.current) return
      setApiTasks(taskItems)
      setFeeds(feedResult.map(mapApiFeed))
      setStats(statsResult)
      setRssReview(reviewResult.items)
      setReviewCount(reviewResult.total)
      setSource('api')
    } catch (error) {
      if (!mountedRef.current || id !== requestId.current) return
      setSource('demo')
      clearApiData()
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        void refreshAuth()
      }
    } finally {
      window.clearTimeout(timer)
    }
  }, [refreshAuth, clearApiData])

  useEffect(() => {
    if (!isAdmin) {
      setSource('demo')
      clearApiData()
      return
    }
    void refresh()
    const interval = window.setInterval(() => void refresh(), 10_000)
    return () => {
      window.clearInterval(interval)
      requestId.current += 1
      requestRef.current?.abort()
    }
  }, [isAdmin, refresh, clearApiData])

  useEffect(() => {
    if (source === 'api') return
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
      : demoTasks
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
      : demoCandidate
  const candidateAnime = candidate?.animeSlug
    ? items.find((anime) => anime.slug === candidate.animeSlug)
    : undefined

  const apiErrorMessage = (error: unknown) =>
    error instanceof ApiError ? error.message : 'API 请求失败'

  const handleApiError = (error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      void refreshAuth()
    }
    toast(apiErrorMessage(error), 'info')
  }

  const addMagnet = async () => {
    const value = magnet.trim()
    if (!value) return
    if (!value.startsWith('magnet:') && !/^https?:\/\//.test(value)) {
      toast('请输入合法的 magnet 链接或种子地址', 'info')
      return
    }

    if (isAdmin) {
      if (source !== 'api') {
        toast('后端管理 API 不可用，当前是演示数据', 'info')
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
      toast('RSS 订阅已同步，3 个新任务入队（演示）', 'info')
      return
    }
    if (source !== 'api') {
      toast('后端管理 API 不可用，当前是演示数据', 'info')
      return
    }
    setRssSyncing(true)
    try {
      const queued = await syncFeeds()
      toast(
        queued.status === 'existing'
          ? 'RSS 同步已在队列中执行'
          : 'RSS 同步已加入后台队列',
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

  const addFeed = async () => {    if (!isAdmin) {
      toast('登录管理员后才能添加订阅', 'info')
      return
    }
    if (source !== 'api') {
      toast('后端管理 API 不可用，当前是演示数据', 'info')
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
        animeId:
          feedKind === 'SINGLE' && feedAnimeId ? feedAnimeId : undefined,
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
      toast('后端管理 API 不可用，当前是演示数据', 'info')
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
      await bindRssItem(item.id, { animeId, episodeNumber })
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
      toast('已忽略该 RSS 条目')
      void refresh()
    } catch (error) {
      handleApiError(error)
    } finally {
      setReviewBusy(null)
    }
  }

  const ignoreCandidate = () => {
    if (source === 'api') {
      toast('后端暂未提供忽略接口，该任务仍待确认', 'info')
      return
    }
    setDemoCandidate(null)
    toast('已忽略本条目，保留原文件名', 'info')
  }

  const confirmCandidate = async () => {
    if (source !== 'api') {
      setDemoCandidate(null)
      toast('已确认匹配，开始生成 HLS（演示）')
      return
    }
    if (!candidateTask) return
    if (!candidateTask.animeId || !candidateTask.matchedEpisode) {
      toast('该任务缺少番剧或集数信息，需要重新识别', 'info')
      return
    }
    try {
      await confirmMatch(candidateTask.id, {
        animeId: candidateTask.animeId,
        episodeNumber: candidateTask.matchedEpisode,
      })
      toast('已确认匹配，开始生成 HLS')
      void refresh()
    } catch (error) {
      handleApiError(error)
    }
  }

  const handleTaskAction = async (task: DownloadTask) => {
    if (source !== 'api') {
      toast(
        task.state === 'seeding' ? '该任务正在做种' : '演示模式：任务状态由 worker 驱动',
        'info',
      )
      return
    }
    if (task.state === 'failed' || task.state === 'needs_review') {
      try {
        await retryTask(task.id)
        toast('任务已重新入队')
        void refresh()
      } catch (error) {
        handleApiError(error)
      }
      return
    }
    toast('任务由后端 worker 驱动', 'info')
  }

  const activeCount =
    source === 'api' && stats
      ? (
          [
            'QUEUED',
            'SCRAPING',
            'DOWNLOADING',
            'IDENTIFYING',
            'TRANSCODING',
          ] as ApiTaskState[]
        ).reduce((sum, state) => sum + stats.byState[state], 0)
      : tasks.filter(
          (task) =>
            task.state !== 'seeding' &&
            task.state !== 'done' &&
            task.state !== 'failed' &&
            task.state !== 'needs_review',
        ).length
  const needsReviewCount =
    source === 'api' ? (stats?.byState.NEEDS_REVIEW ?? apiCandidates.length) : demoCandidate ? 1 : 0
  const readyCount =
    source === 'api'
      ? (stats?.byState.READY ?? 0) + (stats?.byState.SEEDING ?? 0)
      : 3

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
              <i /> {source === 'api' ? 'Worker API 已连接' : 'Worker 演示'}
            </span>
            <span className={cx('data-source', source === 'api' && 'is-api')}>
              {source === 'api' ? 'API 数据' : '演示数据'}
            </span>
            <span>{source === 'api' ? (feeds[0]?.lastSync ?? '尚未同步') : '上次同步 3 分钟前'}</span>
          </div>
        </div>
      </header>

      <div className="manage-stats">
        <div className="manage-stat">
          <span className="manage-stat__icon"><HardDrive size={16} /></span>
          <div>
            <span>媒体库空间</span>
            <strong>2.4 TB <small>/ 8 TB</small></strong>
          </div>
          <div className="manage-stat__bar"><span style={{ width: '31%' }} /></div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon"><Download size={16} /></span>
          <div>
            <span>队列任务</span>
            <strong>{activeCount} <small>个进行中</small></strong>
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon"><Search size={16} /></span>
          <div>
            <span>待确认匹配</span>
            <strong>{needsReviewCount} <small>个低置信度</small></strong>
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon"><Activity size={16} /></span>
          <div>
            <span>已完成入库</span>
            <strong>{readyCount} <small>话</small></strong>
          </div>
        </div>
      </div>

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
            <button type="button" className="btn btn--primary btn--sm" onClick={addMagnet} disabled={!magnet.trim()}>
              <Plus size={13} /> 加入队列
            </button>
          </div>
          <p className="magnet-card__hint">
            提交后自动：读取 infohash → 去重 → 下载 → 启发式识别集数 → ffmpeg 生成 HLS → Bangumi 刮削。
            单条番剧通常 3–8 分钟完成入库。
          </p>
          <div className="magnet-card__foot">
            <span><ShieldCheck size={12} /> 仅接受私网白名单来源</span>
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
                  <span className="scrape-match__placeholder"><FileVideo size={16} /></span>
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
              <div className="scrape-actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={ignoreCandidate}
                >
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
            <Server size={12} /> 4 个 worker · CPU 32%
          </span>
        </div>
        <div className="task-list">
          {tasks.map((task) => {
            const anime = task.animeSlug
              ? items.find((item) => item.slug === task.animeSlug)
              : undefined
            return (
              <article key={task.id} className="task-row">
                <div className="task-row__cover">
                  {anime ? <img src={anime.cover} alt="" /> : <Magnet size={18} />}
                </div>
                <div className="task-row__main">
                  <div className="task-row__top">
                    <strong>{task.title}</strong>
                    <span className={cx('task-state', `is-${task.state}`)}>
                      {task.state === 'downloading' && <Download size={10} />}
                      {task.state === 'transcoding' && <FileVideo size={10} />}
                      {task.state === 'seeding' && <Check size={10} />}
                      {task.state === 'scraping' && <Search size={10} />}
                      {STATE_LABEL[task.state]}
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
                <button
                  type="button"
                  className="task-row__action"
                  aria-label={task.state === 'failed' || task.state === 'needs_review' ? '重试任务' : '任务状态'}
                  onClick={() => void handleTaskAction(task)}
                >
                  {task.state === 'seeding' || task.state === 'done' ? <Check size={14} /> : <Pause size={14} />}
                </button>
              </article>
            )
          })}
        </div>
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
              </div>
            ))}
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
                return (
                  <div className="rss-review__row" key={item.id}>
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
              { icon: Magnet, title: '解析 infohash', desc: 'DHT / Tracker 获取元数据，重复任务直接跳过。' },
              { icon: Download, title: 'qBittorrent 下载', desc: '分类保存到 /downloads，完成后触发 worker。' },
              { icon: Sparkles, title: '文件名识别', desc: '启发式提取番名、季度、集数、字幕组与分辨率。' },
              { icon: FileVideo, title: 'ffprobe + 转码', desc: '生成单档 HLS；字幕与缩略图字段预留但尚未生成。' },
              { icon: Database, title: 'Bangumi 刮削', desc: '匹配条目、缓存封面、写入排期与分集标题。' },
            ].map((step, index) => {
              const Icon = step.icon
              return (
                <div key={step.title} className="pipeline-step">
                  <span className="pipeline-step__index">0{index + 1}</span>
                  <span className="pipeline-step__icon"><Icon size={14} /></span>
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
            {source === 'api' ? '任务与订阅来自后端 API。' : '这是入库工作流的 UI 原型。'}
          </strong>
          真实的下载、转码与刮削由独立的 worker 进程执行（qBittorrent + ffmpeg + Bangumi API），
          前端只负责提交任务和展示状态。详细设计见 <code>docs/ARCHITECTURE.md</code>。
        </p>
        <span className="demo-note__arrow"><ArrowRight size={14} /></span>
      </div>

      <Footer />
    </div>
  )
}
