import { useEffect, useRef, useState } from 'react'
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
import { animeMap } from '../data/anime'
import { initialTasks, rssFeeds, scrapeCandidates } from '../data/mock'
import { useToast } from '../context/ToastContext'
import type { DownloadTask, ScrapeCandidate } from '../types'
import { cx } from '../lib/format'

const STATE_LABEL: Record<DownloadTask['state'], string> = {
  scraping: '解析中',
  downloading: '下载中',
  transcoding: '转码中',
  seeding: '做种中',
  done: '已完成',
}

export function ManagePage() {
  const { toast } = useToast()
  const [tasks, setTasks] = useState<DownloadTask[]>(initialTasks)
  const [magnet, setMagnet] = useState('')
  const [candidate, setCandidate] = useState<ScrapeCandidate | null>(scrapeCandidates[0] ?? null)
  const counter = useRef(0)

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTasks((prev) =>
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
                detail: 'ffmpeg 正在切 HLS · 提取字幕与缩略图',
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
                detail: '入库完成 · 已生成 1080P HLS，正在做种',
              }
            }
            return { ...task, progress: Math.min(100, task.progress + 2) }
          }
          return task
        }),
      )
    }, 1200)
    return () => window.clearInterval(timer)
  }, [])

  const addMagnet = () => {
    const value = magnet.trim()
    if (!value) return
    if (!value.startsWith('magnet:') && !/^https?:\/\//.test(value)) {
      toast('请输入合法的 magnet 链接或种子地址', 'info')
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
    setTasks((prev) => [task, ...prev])
    setMagnet('')
    toast('磁力链已加入解析队列')
  }

  const activeCount = tasks.filter((task) => task.state !== 'seeding' && task.state !== 'done').length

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
              <i /> Worker 正常
            </span>
            <span>上次同步 3 分钟前</span>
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
            <strong>1 <small>个低置信度</small></strong>
          </div>
        </div>
        <div className="manage-stat">
          <span className="manage-stat__icon"><Activity size={16} /></span>
          <div>
            <span>今日入库</span>
            <strong>3 <small>话</small></strong>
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
              placeholder="magnet:?xt=urn:btih:… 或 https://… .torrent"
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
            提交后自动：读取 infohash → 去重 → 下载 → Anitomy 识别集数 → ffmpeg 生成 HLS → Bangumi 刮削。
            单条番剧通常 3–8 分钟完成入库。
          </p>
          <div className="magnet-card__foot">
            <span><ShieldCheck size={12} /> 仅接受私网白名单来源</span>
            <button type="button" onClick={() => toast('RSS 订阅已同步，3 个新任务入队', 'info')}>
              <RefreshCw size={12} /> 从 RSS 同步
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
                <img src={animeMap.get(candidate.animeSlug)?.cover} alt="" />
                <div>
                  <span>匹配到</span>
                  <strong>{animeMap.get(candidate.animeSlug)?.title}</strong>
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
                  onClick={() => {
                    setCandidate(null)
                    toast('已忽略本条目，保留原文件名', 'info')
                  }}
                >
                  <X size={13} /> 忽略
                </button>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => {
                    setCandidate(null)
                    toast('已确认匹配，开始生成 HLS')
                  }}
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
            const anime = task.animeSlug ? animeMap.get(task.animeSlug) : undefined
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
                  aria-label="暂停任务"
                  onClick={() => toast(task.state === 'seeding' ? '该任务正在做种' : '演示模式：任务状态由 worker 驱动', 'info')}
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
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => toast('已打开订阅配置（演示）', 'info')}>
              <Rss size={13} /> 管理订阅
            </button>
          </div>
          <div className="rss-list">
            {rssFeeds.map((feed) => (
              <div key={feed.id} className="rss-row">
                <span className={cx('rss-row__icon', !feed.active && 'is-off')}>
                  <Rss size={14} />
                </span>
                <div className="rss-row__body">
                  <strong>{feed.name}</strong>
                  <span>{feed.url}</span>
                </div>
                <div className="rss-row__meta">
                  <span>{feed.count} 条</span>
                  <small>{feed.lastSync}</small>
                </div>
                <span className={cx('rss-row__status', feed.active ? 'is-on' : 'is-off')}>
                  {feed.active ? '订阅中' : '已暂停'}
                </span>
              </div>
            ))}
          </div>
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
              { icon: Sparkles, title: 'Anitomy 识别', desc: '提取番名、季度、集数、字幕组与分辨率。' },
              { icon: FileVideo, title: 'ffprobe + 转码', desc: '生成 1080P / 720P HLS，提取字幕和雪碧图。' },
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
            <Clock3 size={12} /> 定时任务：每 15 分钟扫描 RSS · 每日 04:00 清理临时文件
          </div>
        </section>
      </div>

      <div className="demo-note">
        <Terminal size={15} />
        <p>
          <strong>这是入库工作流的 UI 原型。</strong>
          真实的下载、转码与刮削由独立的 worker 进程执行（qBittorrent + ffmpeg + Bangumi API），
          前端只负责提交任务和展示状态。详细设计见 <code>docs/ARCHITECTURE.md</code>。
        </p>
        <span className="demo-note__arrow"><ArrowRight size={14} /></span>
      </div>

      <Footer />
    </div>
  )
}
