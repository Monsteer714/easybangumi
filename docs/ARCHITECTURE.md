# EasyBangumi · 架构方案

> 一个只服务 10 人以内小圈的追番站：自动刮削、磁力入库、HLS 播放、多人同步放映。
> 本文描述从当前代码到可上线系统的完整设计。前端代码见 [`web/`](../web)，后端与 Worker 见 [`server/`](../server)，演示数据来自 Bangumi。
>
> **实现状态（2026-12）**：NestJS API、BullMQ Worker、Prisma/PostgreSQL、Redis、Socket.IO 房间后端和 ffmpeg HLS Worker 已实现；前端目录/详情/播放页元数据、登录会话、追番状态、播放源与进度写回、管理任务/RSS、放映室 Socket.IO 同步已接入 API。qBittorrent 5.3.1 本地容器、媒体鉴权、Mikan RSS 自动导入、后端抓取 `.torrent`、真实单集下载与 1080p 直连播放、异步 RSS job 和待审核绑定已实测；三镜像构建、本地分发 Compose（含无需 `.env` 的本地模式一键启动、固定 `admin/admin` 与源码 build override）、loopback HTTP smoke 与 Docker CI required check 已实现；本地模式完整运行 smoke 已在本地整合认证实现后通过；GHCR 发布流水线、Caddy/TLS、`forward_auth` 媒体鉴权、批量聚合 RSS 和生产部署尚未验证。

---

## 1. 结论先行

| 决策        | 选择                                                  | 原因                                                                   |
| ----------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| 系统形态    | **模块化单体 + 独立 Worker**                          | 10 个用户不需要微服务；但下载/转码必须与 API 隔离，避免阻塞请求        |
| 前端        | React 19 + Vite + TypeScript（SPA）                   | 私人站点不需要 SEO，部署简单，开发体验好                               |
| 后端        | Node.js 22 + **NestJS（Fastify 适配器）** + Prisma    | 与前端同语言；Fastify 性能足够；Nest 的模块化便于长期维护              |
| 数据库      | PostgreSQL 16                                         | 关系清晰、事务可靠、备份成熟；这个规模单机绰绰有余                     |
| 队列 / 缓存 | Redis 7 + BullMQ                                      | 转码、刮削、RSS 轮询异步化；房间状态存 PostgreSQL                      |
| 实时同步    | Socket.IO（当前单实例，未接 Redis adapter）           | 只需要同步播放状态，不需要 WebRTC                                      |
| 播放        | HLS + hls.js；新入库媒体统一转码为单档 HLS            | 兼容浏览器；历史 direct MP4 仅在回填前保留，当前不做多码率与按需转码   |
| 下载        | **qBittorrent WebAPI**（磁力/BT）+ aria2（HTTP 备用） | qBittorrent 的 DHT、做种、限速、分类能力成熟                           |
| 刮削        | Bangumi API（当前唯一目录源，未接 AniList）           | 中文番名、分集、放送日历最全；无需自建元数据库                         |
| 反向代理    | Caddy（TLS、静态文件、鉴权转发）                      | 自动 HTTPS，配置短；媒体文件由 Caddy 直接发送（需启用 `forward_auth`） |
| 部署        | 单机 Docker Compose                                   | 一台 N100/N305 或 4C8G VPS 即可；没有 K8s 的必要                       |
| 认证        | 管理员邀请制 + HttpOnly Session Cookie                | 用户 ≤10，不需要开放注册和复杂权限系统                                 |

**一句话拓扑**：浏览器（React + hls.js）→ Caddy → NestJS API / Socket.IO → PostgreSQL + Redis → Worker → qBittorrent / ffmpeg → 本地媒体盘（HLS）。

### 1.1 明确的需求边界

以下内容是当前接受的产品边界，不是待修复缺陷；完整列表见 [REQUIREMENTS.md](./REQUIREMENTS.md)。

- **播放**：只做单档 HLS，不做多码率、ABR 自适应、清晰度切换或按需转码。
- **字幕**：文本字幕统一转 WebVTT；ASS/SSA 特效简化为普通文本；PGS/VobSub 等图形字幕直接忽略。
- **弹幕**：当前不做。生产模式不显示入口；Demo 保留本地层用于界面演示，不接后端。

---

## 2. 目标与约束

### 2.1 产品目标

1. **方便追番**：本季新番、放送日历、继续观看、追番列表、更新提醒。
2. **顺手入库**：粘贴磁力链 / 订阅 RSS → 自动识别番剧与集数 → 自动刮削 → 自动转码 → 可播放。
3. **好用的播放器**：HLS、倍速、字幕、断点续播、快捷键、画中画、手机可用；弹幕当前不做。
4. **一起看**：创建放映室、邀请码、播放/暂停/进度同步、聊天、迟到加入自动追进度。
5. **低维护**：一个人能维护，坏了能看懂，数据能备份。

### 2.2 硬约束

- 活跃用户 **≤ 10**，管理员 1 人。
- 部署在**单台机器**（家用 NAS / 小主机 / VPS），预算敏感。
- 片源为 1080p 日番，单集 24 分钟，MKV/MP4 混合，可能带 ASS 字幕。
- 不对外公开运营；本质是朋友间私人媒体库。
- 峰值并发按 **4 路同时播放** 设计，留 2.5 倍余量。

### 2.3 非目标

- 不做推荐算法、不做开放注册、不做广告/支付、不做多租户。
- 不做实时转码直播 / WebRTC 屏幕共享。
- 不追求 4K / HDR / 杜比视界。先把 1080p 放稳。

---

## 3. 总体架构

```mermaid
flowchart LR
  subgraph Client["浏览器 · 10 人以内"]
    SPA["React SPA<br/>React Router / TanStack Query"]
    Player["自定义播放器<br/>hls.js + WebVTT 字幕"]
    WS["Socket.IO Client<br/>放映室实时同步"]
  end

  subgraph Edge["边缘 / 反向代理"]
    Caddy["Caddy<br/>TLS · 静态站点 · 鉴权转发"]
  end

  subgraph App["应用层（单机 Docker）"]
    API["NestJS API<br/>Fastify · Prisma"]
    Room["Room Gateway<br/>Socket.IO"]
    Worker["Worker<br/>BullMQ 消费者"]
    DB[(PostgreSQL 16)]
    Redis[(Redis 7)]
  end

  subgraph Media["媒体与下载"]
    QB["qBittorrent<br/>WebAPI · DHT"]
    FF["ffmpeg / ffprobe<br/>HLS 切片"]
    Disk[("/srv/media<br/>HLS + 原片")]
  end

  subgraph External["外部元数据"]
    Bangumi["Bangumi API<br/>条目 / 分集 / 日历"]
    RSS["Mikan / Nyaa RSS"]
  end

  SPA --> Caddy
  Player --> Caddy
  WS --> Caddy
  Caddy --> API
  Caddy --> Room
  Caddy -->|"/media/*（需 forward_auth）"| Disk
  API --> DB
  API --> Redis
  API --> Worker
  Worker --> QB
  Worker --> FF
  FF --> Disk
  QB --> Disk
  Worker --> Bangumi
  Worker --> RSS
  API --> DB
```

### 3.1 为什么是「单体 + Worker」

| 方案          | 适合度  | 判断                                                                    |
| ------------- | ------- | ----------------------------------------------------------------------- |
| 单体 + Worker | ✅ 推荐 | 请求路径短、部署一个 compose、排障容易；Worker 独立进程，转码不拖垮 API |
| 全套微服务    | ❌      | 10 个用户引入服务发现、网关、链路追踪，纯属负担                         |
| Serverless    | ❌      | 长时间转码、BT 做种、文件系统、WebSocket 都不合适                       |
| Kubernetes    | ❌      | 单机 Docker Compose 足够；K8s 只会增加运维成本                          |

### 3.2 请求与数据流

**播放页**：

1. 前端请求 `/api/playback/anime/:slug/episodes/:number`（或 `/api/playback/episodes/:episodeId`）。
2. API 返回 `{ hlsUrl, directUrl, subtitles, trickplayUrl, durationSec, width, height }`；`directUrl` 只用于历史 direct 数据，新入库媒体应只有 `hlsUrl`。
3. hls.js 拉取 `master.m3u8`；同源 `/media` 由 API 静态服务并对播放资源校验会话，封面路径 `/media/covers/*` 公开，Caddy 直出需配置 `forward_auth`。
4. 播放中按 15 秒节流 `PUT /api/progress/:episodeId`（暂停/拖动/结束时强制），带 `clientUpdatedAt`；本地先合并，服务端按客户端时间戳条件写入。

**入库**：

1. 前端提交磁力链 → `POST /api/admin/acquisitions`。
2. API 校验 → 写 `DownloadTask` → BullMQ 入队。
3. Worker 的 add 阶段只负责把种子加入 qBittorrent 并写 `DOWNLOADING`，随即返回，不占用 acquisition 并发槽；独立的 monitor 循环每 5 秒扫描 `SCRAPING`/`DOWNLOADING` 任务，更新进度、判断完成/停滞并转交转码。实际下载并发由 qBittorrent `max_active_downloads` 控制，应用层不再限制。低于 5% 进度的种子连续 30 分钟无种子、或 60 分钟无进度才标记为 `STALLED`；5% 以上只受 24 小时硬上限约束，失败时保留 qBittorrent 种子，不删除文件。
4. 完成后读取文件列表 → 启发式文件名识别 → 匹配 Bangumi → 落库 → 触发转码任务。
5. 转码完成后写 `MediaSource`，前端轮询/订阅任务状态，媒体库出现新集。

Hashless RSS/HTTP 任务通过 `easybangumi:<taskId>` tag 认领种子，不会按“最新种子”猜测。Worker 启动时回收 `QUEUED` 和超时的 `SCRAPING`/`DOWNLOADING`/`TRANSCODING` 任务；monitor 循环每 5 秒扫描在途任务，低于 5% 进度连续 30 分钟无种子或 60 分钟无进度会标记为 `STALLED` 并保留 qBittorrent 种子；5% 以上不因停滞自动失败，仅受 24 小时硬上限约束。即使没有活动的 acquisition job，monitor 也会把符合条件的死种标记为 `STALLED: ...`，不再自动删除，便于用户重试或手动清理。暂停时间不计入停滞窗口和硬上限。停滞种仍会留在 qBittorrent，可能占用活动下载槽；可在管理页删除，或启用 qBittorrent 的慢种排队阈值。monitor 的 30 分钟/60 分钟/24 小时计时保存在进程内，Worker 重启会重新计时。转码锁是进程内锁，适合当前单 Worker 部署，多副本部署需要外部锁。

- API 与管理页通过进程内 3 秒 TTL 的 `QbSnapshotService` 读取 qB 快照，任务列表补充 `downloadState/downloadProgress/downloadSpeedBps/downloadEtaSec/torrentState/downloadStale` 和 `downloads` 汇总；Worker monitor 使用同一快照服务做完成检测、hash/tag 认领、停滞/超时和转码交接，DB 进度只作为回退/统计。下载页的删除/暂停/继续以 qB 状态为准；删除先取消关联 job，再调用 qB `torrents/delete`，失败时保留任务。完整的冻结设计、时序图和测试矩阵见 [architecture/download-lifecycle.md](./architecture/download-lifecycle.md)。

**放映室**：

1. 创建房间 → 服务端存 `Room` 快照（集数、时间轴、播放状态、主持人）。
2. 所有人加入后，主持人控制播放；服务端广播权威状态。
3. 客户端用 ping 估计时钟偏移，用 `目标时间 = currentTime + 已流逝时间` 追帧。

---

## 4. 技术栈明细

| 层         | 技术                              | 版本建议          | 备注                                       |
| ---------- | --------------------------------- | ----------------- | ------------------------------------------ |
| Web        | React + Vite + TypeScript         | React 19 / Vite 8 | 当前原型已使用                             |
| 路由       | React Router                      | 7                 | SPA 路由                                   |
| 服务端状态 | TanStack Query                    | 5                 | 缓存、重试、失效                           |
| 播放       | hls.js                            | 1.6+              | 动态 import，只有播放页加载                |
| 样式       | 原生 CSS + Design Tokens          | -                 | 当前原型未引入 UI 框架                     |
| API        | NestJS + @nestjs/platform-fastify | 11                | 模块化；Fastify 适配器                     |
| ORM        | Prisma                            | 6                 | 迁移与类型安全                             |
| 校验       | Zod + nestjs-zod                  | -                 | 请求/任务载荷校验                          |
| 队列       | BullMQ                            | 5                 | Redis 驱动，支持重试/延迟/并发             |
| 实时       | Socket.IO                         | 4                 | 房间、ack、断线重连                        |
| 数据库     | PostgreSQL                        | 16                | 单实例                                     |
| 缓存       | Redis                             | 7                 | 队列 + presence + 房间快照                 |
| 下载       | qBittorrent                       | 5.x               | WebAPI，仅内网                             |
| 转码       | ffmpeg                            | 7.x               | 当前固定 libx264；QSV/NVENC 未接入         |
| 识别       | 内置启发式解析                    | -                 | 解析番名、季、集数、分辨率；未引入 Anitomy |
| 代理       | Caddy                             | 2                 | TLS + 静态文件 + 鉴权                      |
| 监控       | pino + Uptime Kuma                | -                 | 日志 + 存活                                |
| 备份       | pg_dump + restic/rclone           | -                 | 异地备份                                   |

> 如果团队更熟悉 Go，也可以把 API/Worker 换为 Go；**架构不变**。本方案选 Node 是为了前后端同语言和开发速度。

---

## 5. 前端设计

### 5.1 当前实现

| 路由               | 页面       | 关键交互                                                   |
| ------------------ | ---------- | ---------------------------------------------------------- |
| `/`                | 首页       | 继续观看、新番、放映室                                     |
| `/browse`          | 番剧库     | 关键词 + 连载中/已完结，URL 可分享                         |
| `/anime/:slug`     | 番剧详情   | 简介、评分、追番、分集网格、进度、相关推荐、评论           |
| `/watch/:slug/:ep` | 播放页     | 自定义播放器、HLS、字幕、选集、断点续播、评论              |
| `/rooms`           | 放映室列表 | 创建房间、邀请码加入、说明                                 |
| `/rooms/:id`       | 放映室     | 播放器与选集对齐普通播放页、聊天、成员、Socket.IO 同步指标 |
| `/library`         | 我的追番   | 追番日历 + 在看/想看/已看完列表                            |
| `/manage`          | 入库管理   | 磁力链、自动刮削确认、任务队列、RSS、流水线说明            |

- **数据层**：目录、播放页元数据、登录会话、追番状态、播放源/进度写回、管理任务/RSS 走 API；seed 与 localStorage 仅在 `VITE_DEMO_MODE=true` 时作为演示数据启用。
- **播放器**：`src/components/player/VideoPlayer.tsx`，手写控制条、快捷键、HLS 动态加载、断点续播、画中画、字幕轨和宽屏切换；宽屏时选集移到播放器下方。Demo 额外保留本地弹幕层。
- **放映室同步**：生产使用 `src/lib/useRoomSocketSync.ts` 对接 Socket.IO；房主心跳、服务端版本、访客 0.8 秒硬纠偏、聊天与成员列表。`useRoomSync.ts` 仅保留给 Demo 的 BroadcastChannel。
- **设计系统**：`src/styles/base.css` / `components.css` / `pages.css`，深色、樱粉强调色、衬线日文点缀，响应式到 360px。

### 5.2 接口化改造清单

| 现在                             | 上线时                         | 说明                                                                           |
| -------------------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| `anime.seed.json`                | `GET /api/anime`               | 默认只读 API；seed 仅在 demo 模式启用                                          |
| `LibraryContext` + localStorage  | `GET/PUT /api/library`         | 追番状态服务端为准；进度本地优先并写回，逐集历史未读取                         |
| `useRoomSocketSync.ts` Socket.IO | 生产房间同步                   | 保留 `notifyPlay/Pause/Seek` 同构接口；Demo 仍用 BroadcastChannel              |
| `VideoPlayer src={DEMO_HLS}`     | `sources.hlsUrl`               | 默认只播放 API 片源；demo 模式才加载示例流；文本字幕已生成，trickplay 字段预留 |
| 搜索使用本地过滤                 | `GET /api/search?q=`           | 数据量大后交给 Postgres `pg_trgm`                                              |
| 入库模拟任务                     | `POST /api/admin/acquisitions` | 轮询更新任务（SSE 未实现）                                                     |

### 5.3 状态管理边界

- **服务端状态**：番剧、分集、追番、进度、房间、任务 → TanStack Query。
- **播放器瞬时状态**：currentTime、volume、全屏 → 组件内部 ref/state，不放进全局。
- **本地 UI 状态**：Demo 弹幕开关、筛选条件、主题 → URL 参数或 localStorage。
- **进度写入**：本地节流 5s + `visibilitychange`/`beforeunload` 强制 flush；服务端按 `(userId, episodeId)` 和 `clientUpdatedAt` 条件写入。

### 5.4 播放器要点

- HLS 使用 **2 秒分片**，与放映室纠偏粒度和 seek 体验平衡。
- `hls.js` 动态加载，首屏不背 600KB 播放器包。
- 源站支持 Range；Caddy 直接发文件，Node 不参与字节流。
- 字幕（第一版）：内挂 ASS/SRT/WebVTT 与外挂同名字幕统一转 WebVTT，默认顺序为简中内挂 → 简中外挂 → 繁中内挂 → 繁中外挂；ASS 特效会简化为普通文本，PGS/VobSub 等图形字幕直接忽略。外挂字幕按 ffmpeg 默认编码读取，GBK/GB18030 自动探测尚未实现。播放器设置菜单可关闭或切换字幕轨。
- 缩略图预览（目标）：ffmpeg 每 10 秒抽帧生成雪碧图 + WebVTT，播放器 hover 显示。
- 移动端：`playsInline`、点击视频显隐控制条、双击全屏。
- 快捷键：`Space/K` 播放暂停、`←/→` 5s、长按 `→` 临时 2 倍速（画面右上角提示）并在松开后恢复原倍速、`↑/↓` 音量、`F` 全屏、`M` 静音。
- 断点续播：本地进度优先，登录后合并服务端最新进度；`>95%` 则从 0 开始，播完自动标记已看。逐集历史读取尚未实现。

> 当前已生成文本字幕轨；trickplay 缩略图和雪碧图仍未生成。图形字幕不转写、不烧录。

---

## 6. 后端设计

### 6.1 模块划分

```text
server/src/
├── auth/            登录、会话、邀请码
├── users/           个人资料、管理员
├── catalog/         番剧、分集、标签、排期
├── library/         追番状态、观看进度
├── playback/        播放源（字幕/trickplay 字段预留）
├── rooms/           放映室 REST + Socket.IO Gateway
├── acquisitions/    磁力、RSS、下载任务、刮削确认
├── media/           媒体文件索引（清理策略未实现）
├── jobs/            BullMQ 队列定义与调度
└── common/          配置、日志、错误、守卫

server/src/worker/
├── pipeline.service.ts   qBittorrent 添加/轮询、识别、转码调度
├── worker.service.ts     BullMQ Worker 生命周期与定期回收
└── torrent-match.ts      任务标签匹配，避免 hashless 任务认领无关种子

server/src/worker.ts      独立 Worker 入口
```

### 6.2 认证与权限

- **不开放注册**。管理员生成一次性邀请码（默认 7 天有效），用户凭码设置用户名/密码。
- **显式 local 模式**（`APP_MODE=local`，默认 `production`）：仅非 production 且 `COOKIE_SECURE=false` 时允许，提供固定 `admin/admin` 登录（真实 Argon2 hash + 正常 HttpOnly Session），关闭注册、邀请创建和改密接口；`GET /api/auth/config` 返回前端所需能力标志。local 模式与 production 模式通过启动校验硬隔离，不改变 production 的邀请制/密码策略。
- 注册先校验邀请码，再计算 Argon2 哈希；邀请码只在用户和会话创建成功时标记已用。注册按 IP 限制为 10 次/小时。
- 密码使用 Argon2id；登录成功发 **HttpOnly + Secure + SameSite=Lax** 的 session cookie。`NODE_ENV=production` 时必须显式设置 `COOKIE_SECURE=true`，否则进程拒绝启动；开发/测试默认不要求 Secure。
- 登录失败在 Argon2 校验前计数：IP+用户名 5 次/15 分钟，IP 20 次/15 分钟，用户名 10 次/15 分钟。当前是单进程内存滑动窗口，多副本部署时每个副本独立计数，横向扩展前应迁移到 Redis。
- 只信任显式配置的反向代理地址；默认 `TRUST_PROXY=loopback`，禁止信任任意 `X-Forwarded-For`。
- Session 表存 token 哈希、过期时间；管理端可踢下线。会话 30 天，滑动续期。
- 角色只有两种：`admin` / `member`。管理员可入库、删库、管理邀请码；成员只能看和同步。
- 因为前后端同源，CSRF 风险低；所有写操作仍校验 `Origin`，并加 `SameSite=Lax`。
- 如果站点不公开：优先放到 **Tailscale** 或 **Cloudflare Access** 后面，多一层设备/邮箱认证。
- 以上为默认 `APP_MODE=production` 的认证行为。`APP_MODE=local`（必须 `NODE_ENV != production` 且 `COOKIE_SECURE=false`）仅用于本地/私有网络：接受固定 `admin/admin`、由 API 启动时确保真实管理员用户（Argon2 哈希，正常 HttpOnly Session），禁用注册/创建邀请码/修改密码（403），并公开 `GET /api/auth/config` 返回 `{ mode, registrationEnabled, inviteCreationEnabled, passwordChangeEnabled }`（local 全 false，production 全 true）。生产认证与邀请制不变；细节与安全警告见 [engineering/local-mode.md](./engineering/local-mode.md)。

### 6.3 数据模型

```prisma
model User {
  id           String   @id @default(cuid())
  name         String
  email        String?  @unique
  passwordHash String
  role         Role     @default(MEMBER)
  createdAt    DateTime @default(now())
  library      LibraryEntry[]
  progress     WatchProgress[]
  sessions     Session[]
}

model Invite {
  id        String   @id @default(cuid())
  codeHash  String
  createdBy String
  usedBy    String?
  expiresAt DateTime
  usedAt    DateTime?
}

model Anime {
  id           String    @id @default(cuid())
  bangumiId    Int?      @unique
  anilistId    Int?
  slug         String    @unique
  titleCn      String
  titleJa      String
  titleRomaji  String?
  synopsis     String?
  coverPath    String?
  year         Int?
  season       String?
  status       AnimeStatus
  weekday      Int?
  airTime      String?
  totalEps     Int?
  studio       String?
  source       String?
  rating       Float?
  rank         Int?
  tags         Json?
  episodes     Episode[]
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
}

model Episode {
  id          String   @id @default(cuid())
  animeId     String
  number      Float
  title       String?
  titleJa     String?
  airDate     DateTime?
  durationSec Int?
  media       MediaSource?
  progress    WatchProgress[]
  anime       Anime    @relation(fields: [animeId], references: [id])
  @@unique([animeId, number])
  @@index([airDate])
}

model MediaSource {
  id          String   @id @default(cuid())
  episodeId   String   @unique
  state       MediaState
  hlsPath     String?
  directPath  String?
  subtitleTracks Json?
  trickplayPath  String?
  width       Int?
  height      Int?
  bitrateKbps Int?
  sizeBytes   BigInt?
  createdAt   DateTime @default(now())
  episode     Episode  @relation(fields: [episodeId], references: [id])
}

model LibraryEntry {
  userId  String
  animeId String
  status  LibraryStatus  // WATCHING / WISH / DONE
  addedAt DateTime @default(now())
  @@id([userId, animeId])
}

model WatchProgress {
  userId          String
  episodeId       String
  positionSec     Int
  durationSec     Int
  completed       Boolean  @default(false)
  clientUpdatedAt DateTime @default(now())
  updatedAt       DateTime @updatedAt
  @@id([userId, episodeId])
  @@index([userId, updatedAt])
}

model DownloadTask {
  id          String   @id @default(cuid())
  infohash    String?  @unique
  title       String
  magnet      String
  animeId     String?
  episodeId   String?
  state       TaskState
  progress    Int      @default(0)
  speedBps    BigInt?
  etaSec      Int?
  savePath    String?
  error       String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}

model Room {
  id           String   @id @default(cuid())
  code         String   @unique
  name         String
  hostId       String
  episodeId    String
  status       RoomStatus @default(OPEN)
  currentTime  Float    @default(0)
  playing      Boolean  @default(false)
  version      Int      @default(0)
  updatedAt    DateTime @updatedAt
  createdAt    DateTime @default(now())
  members      RoomMember[]
  messages     RoomMessage[]
}

model RoomMember {
  roomId   String
  userId   String
  role     RoomRole @default(GUEST)
  joinedAt DateTime @default(now())
  @@id([roomId, userId])
}

model RoomMessage {
  id        String   @id @default(cuid())
  roomId    String
  userId    String
  body      String
  createdAt DateTime @default(now())
  @@index([roomId, createdAt])
}
```

关键索引：

- `Anime(slug)`、`Anime(bangumiId)`、`Episode(animeId, number)`。
- `WatchProgress(userId, updatedAt)` 用于“继续观看”。
- `DownloadTask(infohash)` 去重。
- `Room(code)` 用于邀请码加入。

### 6.4 API 设计（REST）

| 方法   | 路径                                         | 说明                                                                                |
| ------ | -------------------------------------------- | ----------------------------------------------------------------------------------- |
| POST   | `/api/auth/login`                            | 用户名/密码登录                                                                     |
| POST   | `/api/auth/logout`                           | 注销                                                                                |
| GET    | `/api/auth/me`                               | 当前用户                                                                            |
| GET    | `/api/auth/verify`                           | 会话校验：有效 204 无 body，无效/缺失 401；供 Caddy `forward_auth` 与媒体守卫使用   |
| GET    | `/api/auth/config`                           | 公开能力开关：`mode` 与注册/邀请码/改密是否启用；local 全 false，production 全 true |
| POST   | `/api/auth/register`                         | 邀请码注册（local 模式 403）                                                        |
| POST   | `/api/auth/invites`                          | 管理员生成邀请码（local 模式 403）                                                  |
| POST   | `/api/auth/change-password`                  | 修改密码（local 模式 403）                                                          |
| GET    | `/api/anime`                                 | `q / genre / status / sort / page / pageSize`                                       |
| GET    | `/api/anime/:slug`                           | 详情 + 分集                                                                         |
| GET    | `/api/anime/:slug/episodes`                  | 分集列表                                                                            |
| GET    | `/api/anime/calendar`                        | 本周放送日历                                                                        |
| GET    | `/api/playback/episodes/:episodeId`          | 按分集 ID 取播放源                                                                  |
| GET    | `/api/playback/anime/:slug/episodes/:number` | 按番剧 slug + 集数取播放源                                                          |
| GET    | `/api/library`                               | 当前用户追番，含每个番剧的 `latestProgress`                                         |
| PUT    | `/api/library/:animeId`                      | 修改状态                                                                            |
| DELETE | `/api/library/:animeId`                      | 取消追番                                                                            |
| GET    | `/api/library/continue`                      | 继续观看列表                                                                        |
| GET    | `/api/library/stats`                         | 追番与观看统计                                                                      |
| PUT    | `/api/progress/:episodeId`                   | `{ positionSec, durationSec, completed?, clientUpdatedAt? }`                        |
| POST   | `/api/rooms`                                 | 创建房间                                                                            |
| GET    | `/api/rooms`                                 | 公开房间列表                                                                        |
| GET    | `/api/rooms/:id`                             | 房间快照                                                                            |
| POST   | `/api/rooms/:id/join`                        | 邀请码加入                                                                          |
| GET    | `/api/rooms/:id/messages`                    | 最近 50 条聊天                                                                      |
| POST   | `/api/rooms/:id/messages`                    | 发送聊天                                                                            |
| POST   | `/api/admin/acquisitions`                    | 磁力 / RSS 入库                                                                     |
| GET    | `/api/admin/tasks`                           | 任务列表（DB 状态 + qB 下载快照/汇总）                                              |
| POST   | `/api/admin/tasks/batch`                     | 批量 pause/resume/start/retry/delete（最多 100，逐项结果）                          |
| POST   | `/api/admin/tasks/:id/pause`                 | 暂停 qBittorrent 任务                                                               |
| POST   | `/api/admin/tasks/:id/resume`                | 继续 qBittorrent 任务                                                               |
| POST   | `/api/admin/tasks/:id/retry`                 | 重试                                                                                |
| DELETE | `/api/admin/tasks/:id`                       | 删除任务并踢出 qBittorrent 队列                                                     |
| POST   | `/api/admin/tasks/:id/confirm`               | 人工确认匹配                                                                        |
| GET    | `/api/admin/feeds`                           | RSS 列表                                                                            |
| POST   | `/api/admin/feeds`                           | 添加订阅                                                                            |
| PATCH  | `/api/admin/feeds/:id`                       | 修改订阅                                                                            |
| DELETE | `/api/admin/feeds/:id`                       | 删除订阅                                                                            |
| POST   | `/api/admin/feeds/sync`                      | 手动同步 RSS                                                                        |
| GET    | `/api/admin/stats`                           | 任务/订阅统计                                                                       |

HTTP 契约由 `server/contract/` 生成到 `docs/api/openapi.yaml`，前端类型由
`web/src/api/schema.d.ts` 生成并经 `web/src/api/types.ts` 复用。`server/` 的
`openapi:check` 和 `web/` 的 `api:check` 用于检测生成物是否过期，并在
`.github/workflows/ci.yml` 中随 PR/push 执行；契约测试会解析 controller 装饰器，
确保每个 HTTP 路由都注册在 OpenAPI 文档中。Socket.IO 事件不在 OpenAPI 范围内，
仍由 `web/src/api/types.ts` 手写。CI 的 `server` job 现在会启动 PostgreSQL 16 / Redis 7
service containers，执行 `prisma migrate deploy`、`prisma migrate diff --exit-code` 和
`npm run test:integration`，覆盖迁移、任务删除、转码恢复、BullMQ 取消、auth/session、
library 进度和系统状态；这验证的是数据库/队列边界，仍不是完整的 API 运行时契约测试。
集成测试范围与限制见 [engineering/integration-tests.md](./engineering/integration-tests.md)。

媒体路径：

- `/media/hls/{animeId}/{episodeId}/master.m3u8`
- `/media/covers/bgm-{bangumiId}.jpg`（导入封面；种子封面使用 `{slug}.jpg`）
- `/media/trickplay/{episodeId}/index.vtt`（字段预留，当前未生成）

当前 API 用 `@fastify/static` 从 `MEDIA_ROOT` 提供这些文件。`/media/*` 的 `onRequest` 钩子在读取文件前复用 `SessionGuard` 的 cookie 提取和 `AuthService.validateSession`；缺失或无效会话返回 401 JSON。封面路径 `/media/covers/<file>` 是公开目录元数据，不要求会话；其余 `/media` 播放资源仍受保护。`/api/*`、`/api/health` 和 SPA 不受影响。`<video>` / hls.js 对同源 `/media` 请求会自动携带 HttpOnly、SameSite=Lax 的 session cookie，不需要 `Authorization` 头或 URL 签名。

`GET /api/auth/verify` 由同一个 `SessionGuard` 保护：有效会话返回 204 无 body，缺失/无效返回 401。它供 Caddy `forward_auth`、外部探活和媒体守卫使用。

如果由 Caddy 直接 `file_server` 提供 `/media/*`，请求不会经过 API 钩子，必须配置 `forward_auth`（见 12.2）或改为反代到 API，否则媒体未受会话保护。web 镜像内置的 `web/Caddyfile` 仍属于这种未鉴权形态，只应在可信私有网络使用。当前每个 HLS 分片都会触发一次 session 查询，并机会性更新 `lastSeenAt`；目标规模下可接受，但这是逐请求数据库校验，不是缓存授权。Caddy/TLS 与 `forward_auth` 配置尚未在本仓库验证。

带会话的媒体响应不应被共享缓存长期复用；启用 `forward_auth` 时应检查 Caddy 的 `Cache-Control` 设置，避免把私有媒体标记为 `public`。

### 6.5 进度与追番的一致性

- 进度写入幂等：客户端带 `clientUpdatedAt`，服务端与 `WatchProgress.clientUpdatedAt` 比较；旧时间戳不覆盖新时间戳（响应返回当前已存储的进度），相同时间戳视为重复写入。未带时间戳的请求按服务端当前时间处理。
- 完成判定：`positionSec / durationSec >= 0.95` 或播到 `ended`，写 `completed=true`。
- 追番状态变化只由显式操作或首次播放触发（首次播放自动进 `WATCHING`）。
- “继续观看”只取存在 `LibraryEntry` 的 anime 最新一条进度，并排除 `completed` 或 `positionSec / durationSec >= 0.95` 的条目；列表按 `updatedAt DESC`。
- 多端并发时写入顺序以 `clientUpdatedAt` 为准，展示排序仍用服务端 `updatedAt`；客户端时钟需基本同步，严重偏快的时钟会压制其他设备的写入。不做 CRDT，视频进度不是协同编辑。

---

## 7. 番剧刮削

### 7.1 数据源

| 来源            | 用途     | 说明                                                 |
| --------------- | -------- | ---------------------------------------------------- |
| **Bangumi API** | 主数据源 | 中文名、日文名、简介、评分、分集标题、放送星期、日历 |
| AniList GraphQL | 未接入   | 预留：罗马音、英文艺名、跨语言别名                   |
| TMDB TV         | 未接入   | 预留：欧美动画/剧集                                  |
| 本地文件信息    | 校验     | 分辨率、字幕组、集数、片源版本                       |

当前实现只使用 Bangumi API 和本地文件名启发式解析；AniList/TMDB 客户端尚未实现。

### 7.2 匹配流程

```mermaid
flowchart TD
  A["下载完成"] --> B["扫描视频文件<br/>过滤 sample / NCOP / 广告"]
  B --> C["启发式文件名解析<br/>标题 · 季 · 集 · 分辨率 · 字幕组"]
  C --> D{"手动指定了 animeId?"}
  D -->|是| E["直接绑定"]
  D -->|否| F["Bangumi 搜索<br/>中文 / 日文 / 罗马音"]
  F --> G["候选评分<br/>标题 70% + 年份 15%<br/>+ 集数 15%"]
  G --> H{"置信度 ≥ 0.80?"}
  H -->|是| I["自动匹配"]
  H -->|否| J["进入待确认队列"]
  J --> K["前端确认 / 选择正确条目"]
  I --> L["写入 Episode + 封面 + 分集"]
  K --> L
  L --> M["触发转码"]
```

- 请求必须带可识别的 User-Agent，控制 **≤1 req/s**；所有元数据落库并本地缓存封面，避免每次打开页面回源。
- 分集数据按 `subject_id + type=0` 拉取，保留 `airdate`；未播出的集数显示“未播出”。
- `Anime.totalEpisodes` 取 Bangumi `eps`（当前 subject/季的集数），不取 `total_episodes`（可能是跨季/系列总数，例如 `eps=13` 而 `total_episodes=27`）。否则会把第一季的绝对集数误判为“仍在第一季范围内”，重新产生越界 provisional。
- 排期每天同步一次；追番更新提醒可以在放送日 20:00 检查一次。
- 封面下载到 `/srv/media/covers/bgm-{bangumiId}.jpg`，下载后立即用 ffmpeg 缩放填充并居中裁剪为 `565×800` JPEG，再写临时文件原子替换；缩放失败只跳过封面，不阻断条目落库。`565` 不能被 JPEG 默认的 4:2:0 色度采样整除，输出显式使用 `-pix_fmt yuvj444p`，否则会得到 `564×800`。历史封面用 `node scripts/normalize-covers.mjs` 回填。

### 7.3 文件命名与目录

```text
/srv/media/
├── covers/
│   ├── bgm-{bangumiId}.jpg                      # 导入封面，565×800
│   └── {slug}.jpg                               # 种子/历史封面；回填后为 565×800
├── originals/
│   └── {animeId}/S01/{releaseGroup}-E01.mkv     # 可选，保留做种
└── hls/
    └── {animeId}/S01/EP01/
        ├── master.m3u8
        ├── 1080p/index.m3u8 + seg_00001.m4s ...
        ├── 720p/index.m3u8 + ...
        ├── thumbnails.vtt + sprite.jpg
        └── subtitles/zh-Hans.ass / .vtt
```

- 原片保留与 HLS 清理策略尚未实现；当前没有自动清理定时任务。

当前 worker 实际输出 `hls/{animeId}/{episodeId}/master.m3u8` + `segment_*.ts`，只有单一 HLS 档位；字幕输出到 `subtitles/{animeId}/{episodeId}/*.vtt`。上面的 `1080p/`、`720p/` 和雪碧图目录是目标结构，尚未生成。

- 所有路径来自数据库 ID，**永远不用用户提交的文件名拼路径**。

---

## 8. 磁力链与自动下载

### 8.1 链路

```mermaid
sequenceDiagram
  autonumber
  participant U as 前端
  participant A as API
  participant Q as BullMQ
  participant W as Worker
  participant B as qBittorrent
  participant F as ffmpeg
  participant G as Bangumi

  U->>A: POST /acquisitions { magnet }
  A->>A: 校验 scheme / infohash / 去重
  A->>Q: enqueue acquire
  A-->>U: 202 + taskId
  Q->>W: acquire
  W->>B: /torrents/add (category=fanyu)
  loop 每 3s
    W->>B: /torrents/info
    W->>A: 更新进度
  end
  B-->>W: 下载完成
  W->>W: 启发式文件名识别 + 匹配
  W->>G: 拉取条目 / 分集
  W->>Q: enqueue transcode
  Q->>W: transcode
  W->>F: ffmpeg -hls_time 2 ...
  F-->>W: master.m3u8
  W->>A: MediaSource READY
  U->>A: 轮询任务状态看到新集
```

### 8.2 qBittorrent 配置要点

- WebUI 只监听 `127.0.0.1:8080` 或 Docker 内网；API 用随机强密码。
- 固定分类 `fanyu`，固定保存目录 `/downloads`，开启“为所有文件创建子文件夹”。
- 限速：上传给足（做种），下载按线路设置；连接数 200 左右即可。
- API 使用 cookie 登录后调用 `/api/v2/torrents/add`、`/info`、`/files`、`/delete`。
- qBittorrent 5.3 成功登录返回 204 空 body；客户端同时接受 204 与旧版 200 `"Ok."`。
- 宿主机运行 Worker、容器运行 qBittorrent 时，必须让两端的下载根路径一致（同路径 bind mount，或统一 `DOWNLOAD_ROOT`），否则任务会以“文件在下载根之外”失败。
- 排序/去重：优先 `infohash`，没有 infohash 时用 `(title, size)` 做短期去重。
- RSS：Mikan 的个人订阅 RSS 里每个 item 的 enclosure 是 `.torrent`；定时拉取 → 解析标题 → 匹配追番 → 自动添加。Nyaa 作为补充。

### 8.3 识别与确认

- 文件名启发式解析失败时不要把文件名直接当标题；标记 `NEEDS_REVIEW`，前端展示候选。
- 置信度 <0.8 的条目不自动入库，避免把“第二季 第 10 话”挂到第一季。
- 手动磁力链没有 RSS 预绑定，下载完成后走与 RSS 相同的 `CatalogImportService.resolveByTitle({allowImport:true})` 回退：自动搜索/导入 Bangumi 条目、刮削封面与分集、`ensureEpisode` 后预绑定并转码。回退失败或置信度不足才进入 `NEEDS_REVIEW`。
- 同一个 infohash 只允许一个任务；重复提交直接返回已有任务。
- 任务状态：`QUEUED → SCRAPING → DOWNLOADING → IDENTIFYING → TRANSCODING → READY / FAILED / NEEDS_REVIEW`。

### 8.4 Mikan RSS 自动导入

管理员在 `/manage` 添加 Mikan RSS 后，调度器每 15 分钟同步一次：

```text
RSS 条目
  → 解析标题（番名/季/集/字幕组/分辨率）
  → RssFeed 已绑定番剧？直接用
  → 本地 AnimeAlias/标题匹配
  → Bangumi 搜索
  → 高置信度自动导入/更新（syncSubject）
  → ensureEpisode（Bangumi 缺集时创建 provisional 集）
  → 创建 DownloadTask（matchSource=RSS_BOUND，预绑定 animeId/episodeId）
  → Worker 下载后信任预绑定，不再启发式改绑
```

- `RssFeed.kind`：
  - `SINGLE`：单番 RSS，首次匹配后写入 `animeId`，后续条目直接复用。
  - `AGGREGATE`：聚合 RSS，每条独立匹配；高置信度自动导入，低置信度进入 `RssItem.state=NEEDS_REVIEW`。
- `RssFeed.autoImport=false` 时只匹配已存在的目录，不自动新建番剧。
- `RssItem` 记录 guid/enclosure/title/解析结果/状态/错误，按 enclosure URL 去重，失败或待审核条目可随下一轮同步重试。
- 自动导入置信度阈值 0.8，且要求与第二名有足够差距；RSS 搜索还接受达到 0.7 且明显领先第二名的首条结果，否则进入待审核，避免错误建目。
- 标题匹配会读取 Bangumi 条目的英文名/罗马音等别名；只有英文发布名（如 `Ao Ashi S2`）时也能匹配到中文/日文条目，别名缺失或仍有歧义时进入待审核。
- 发布名解析支持 `★` 分隔的 Mikan 格式；`_` 分隔的中英文片段（如 `青之芦苇_Ao Ashi`）和纯 CJK 字幕方括号（如 `[繁日双语]`）会分别进入标题槽与字幕字段。结构化解析器输出中/英/日标题、媒体类型和发布形态，RSS 与手动磁力先匹配所有标题候选的别名/本地目录；RSS 再按 `feed.autoImport` 回退 Bangumi 搜索，手动磁力始终允许自动导入。
- 未带季标记的单集发布按第一季优先匹配；同一标题同时挂在多季时，先选集数落在该季范围内的最早季，只有前一季放不下时才通过 `episodeOffset` 选择续季。显式 `S02`/`第二季` 仍精确匹配对应季。
- 范围/合集/电影/OVA/SP/PV 等非单集资源由准入策略转 `NEEDS_REVIEW` 或忽略，不会自动创建单集下载任务。
- 解析引擎的现状、目标数据模型、准入策略、测试与迁移路线见 [parser-engine.md](./parser-engine.md)。
- 临时集写 `Episode.provisional=true`；后续 Bangumi 同步会覆盖标题/日期并清除 provisional。自动链路不会为“超出该季 `totalEpisodes`”的集数创建 provisional 集；这类资源进入 `NEEDS_REVIEW`。人工确认后仍可手动创建。
- 绝对集数映射：`Anime.episodeOffset` 把发布名里的绝对集数换算成季内集数（冰之城墙第二季 `Anime.episodeOffset=-14`，药屋少女第三季 `Anime.episodeOffset=-48`）。匹配时优先选择换算后落在该季范围内的条目；已带季标记或原始集数已在范围内的资源不重复相减。`RssFeed.episodeOffset` 是独立的单番订阅覆盖层，非 0 时优先于番剧偏移，两者不相加。详见 [parser-engine.md](./parser-engine.md#81-绝对集数与季内集数偏移)。
- RSS 待审核条目支持“记住偏移”：绑定目标番剧/集数时写入 `Anime.episodeOffset` 并补充标题别名，后续同标题资源自动换算。任务待确认面板可修改目标番剧/集数；季内缺集由人工确认创建，季外确认返回 400。
- 支持 magnet 和 HTTP(S) `.torrent` enclosure。
- 该链路只处理单集资源；无法确定正集数的批量/合集条目会进入 `NEEDS_REVIEW`。
- RSS 抓取使用 `HTTPS_PROXY`/`HTTP_PROXY`（遵守 `NO_PROXY`）；Bangumi API 的 `fetch` 由启动脚本设置 `NODE_USE_ENV_PROXY=1` 以在代理环境下工作。
- 管理 API：`POST /api/admin/feeds`、`POST /api/admin/feeds/sync`（202 + jobId）、`GET /api/admin/jobs/:id`、`GET /api/admin/rss/items`、`POST /api/admin/rss/items/:id/bind`、`DELETE /api/admin/rss/items/:id`、`GET /api/admin/catalog/bangumi/search`、`POST /api/admin/catalog/bangumi/import`。
- 任务控制：`GET /api/admin/tasks` 返回 DB 流水线状态、`paused`，以及 qB 快照派生的 `downloadState/downloadProgress/downloadSpeedBps/downloadEtaSec/torrentState/downloadStale` 和 `downloads` 汇总；下载阶段 UI 以 qB 状态为准。`POST /api/admin/tasks/:id/pause|resume` 按 qB 状态暂停/恢复，任意 DB 状态只要存在 torrent 即可操作；`POST /api/admin/tasks/:id/retry` 重试；`DELETE /api/admin/tasks/:id` 允许所有状态，qB 删除成功或 torrent 已不存在后删除 DB 行，并把关联 `RssItem` 标记为 `IGNORED`，避免下一轮 RSS 同步重新建任务；qB 删除失败保留任务并返回 502，best-effort 取消关联 job 但保留已下载文件。`POST /api/admin/tasks/batch` 提供批量 pause/resume/start/retry/delete：单批最多 100、请求内 item 并发 3、逐项结果；`start`/`retry` 只负责入队 acquire，下载和转码仍由 Worker 按队列并发执行；删除每个任务的 RSS + DownloadTask 写入使用单个 PG 事务，qB/Redis 不在事务内。`DELETE /api/admin/rss/items/:id` 同样标记 `IGNORED` 而不是删除记录。批量契约、时序图和测试矩阵见 [task-batch-actions.md](./architecture/task-batch-actions.md)，单任务生命周期见 [download-lifecycle.md](./architecture/download-lifecycle.md)。
- 手动同步只入队，不在 HTTP 请求里执行；稳定 job id 防止同一 feed 重复排队。RSS 维护队列并发为 1，保证同一进程内同步串行；acquisition 队列并发由 `ACQUISITION_CONCURRENCY` 控制（默认 3），但只限制“添加种子”阶段的并发，不限制实际下载数量。
- `GET /api/admin/system/status`（管理员）返回数据库/Redis 延迟、worker 心跳、三个 BullMQ 队列计数，以及任务总数/超时/下载卡住计数。Worker 每 10 秒向 Redis 写入 `easybangumi:worker:heartbeat`（30 秒 TTL）；管理页每 10 秒轮询该接口。
- 下载超时错误使用 `TIMEOUT: ` 前缀，停滞错误使用 `STALLED: ` 前缀；管理页分别显示“超时”和“停滞”徽标。阈值由 `DOWNLOAD_NO_SEED_MS`、`DOWNLOAD_STALL_MS`、`DOWNLOAD_STALL_MIN_PROGRESS`、`DOWNLOAD_MAX_MS` 配置。当前未引入 Prometheus/Grafana，后续可在同一服务上增加 `/metrics`。
- `.torrent` enclosure 由后端通过代理抓取、限制 10 MB、拒绝 HTML、multipart 上传 qBittorrent；qBittorrent 不需要访问 Mikan 等 RSS 站点。magnet 仍走 URL 添加。
- `BANGUMI_TIMEOUT_MS` 可配置（默认 120 秒，上限 300 秒），用于 Bangumi episodes 等慢接口；超时会返回 504。
- 限制：尚未实现按番剧的字幕组/分辨率偏好、批量种子拆分和 OVA/SP 独立模型；Review 已支持绑定已有番剧、忽略、搜索 Bangumi 并导入缺失条目。

---

## 9. 转码与播放

### 9.1 决策树

```text
ffprobe
└─ 所有新入库媒体
    └─ 转码单档 HLS（libx264 + AAC）
```

- 新入库媒体不再生成 direct MP4；`directPath` 只保留给历史数据和一次性回填前的播放 fallback。回填完成后，新播放源应只有 `hlsPath`。
- 转码只在入库时一次，不做 per-session 转码；多码率/ABR 按需求边界不做，当前也未实现 MKV 重封装、硬件加速。
- HLS 参数：
  - 分片 2s，`-hls_playlist_type vod`，MPEG-TS；
  - 单档 `libx264 -preset veryfast -crf 21`；
  - 音频 AAC 128kbps，保留默认音轨。
- 转码并发 `TRANSCODE_CONCURRENCY` 建议 **1**（N100）或 2（4C8G VPS），避免转码把 API/播放卡死。用 `nice`/cgroup 限 CPU。下载并发由 qBittorrent 的 `max_active_downloads` 控制，Worker 的 `ACQUISITION_CONCURRENCY` 只限制添加种子的并发；其余下载进入 `queuedDL` 等待，不会被 worker 判为死种。
- 字幕：内挂 ASS/SRT/WebVTT 与外挂同名字幕转为 WebVTT，输出到 `subtitles/{animeId}/{episodeId}/*.vtt`；只转换文本字幕，PGS/VobSub 等图形字幕忽略。外挂字幕按 ffmpeg 默认编码读取，GBK/GB18030 自动探测未实现；暂不支持 JASSUB 特效渲染和字幕延迟微调。媒体输出成功后才发布字幕目录，失败重试保留旧字幕。
- 缩略图：未实现 trickplay/雪碧图；`trickplayPath` 字段预留。
- 转码完成写 `MediaSource.state=READY`，并写入 `hlsPath`。历史 `directPath` 数据在回填完成前仍可由 playback 返回。
- 存量迁移：在 Worker 空闲时运行 `cd server && npm run hls:backfill -- --dry-run` 检查，再运行 `npm run hls:backfill`。失败会保留原 direct 源，可重复执行；脚本不会自动删除原 MP4。

### 9.2 带宽估算

| 场景        | 码率      | 4 路并发   |
| ----------- | --------- | ---------- |
| 1080p H.264 | 5 Mbps    | 20 Mbps    |
| 720p        | 2.8 Mbps  | 11.2 Mbps  |
| 直连原片    | 8–12 Mbps | 32–48 Mbps |

公网经 Cloudflare Tunnel 时，先测隧道/上传吞吐。当前 1080p HLS 分片约 3.5 Mbps，稳定播放至少需要高于该码率的持续带宽；不足时应降低输出码率，而不是继续依赖 direct MP4。

家用宽带建议 **上传 ≥100 Mbps**；如果上传有限，应限制同时播放人数，或把媒体放对象存储 + CDN。当前转码不生成 720p 档。10 人小圈通常不会 4 人同时看，实际压力更小。

### 9.3 存储估算

- 单集 1080p H.264：约 350–600 MB；HLS 增加 10–20%。
- 12 话一季：约 5–8 GB；50 部番约 300–400 GB。
- 原片 + HLS 双份时翻倍；8 TB 盘足够容纳几年。
- 元数据、封面、数据库：<5 GB。

---

## 10. 放映室同步协议

### 10.1 目标

- 同一房间的所有人，画面偏差 **P95 < 300ms**。
- 支持暂停、拖动、迟到加入、主持人掉线、聊天。
- 服务端是唯一权威；客户端不互相 P2P 同步。

### 10.2 状态模型

```ts
type RoomState = {
  roomId: string
  episodeId: string
  hostId: string
  currentTime: number // 服务端时间轴上的秒数
  playing: boolean
  updatedAt: number // 服务端毫秒时间戳
  version: number // 每次控制 +1，用于丢弃乱序消息
  status: 'playing' | 'paused' | 'buffering'
}
```

加入房间时，服务端返回快照 + 服务器时间：

```ts
type Snapshot = {
  state: RoomState
  serverNow: number
  members: Member[]
}
```

客户端连接后立即 ping，之后每 5 秒采样；用 RTT 最小的样本估算 `offset = serverNow - clientNow`，并直接使用事件携带的服务端时间计算目标位置：

```text
if playing:
  target = state.currentTime + (event.serverNow - state.updatedAt) / 1000
else:
  target = state.currentTime
```

### 10.3 事件

| 方向 | 事件            | 载荷                            | 说明                                           |
| ---- | --------------- | ------------------------------- | ---------------------------------------------- |
| C→S  | `room:join`     | `{ roomId }`                    | 加入并拿快照（房间 ID 或邀请码由 REST 先解析） |
| C→S  | `room:control`  | `{ action, time, version }`     | 仅 host/co-host                                |
| C→S  | `room:ping`     | `{ t0 }`                        | 时钟同步                                       |
| C→S  | `room:chat`     | `{ text }`                      | 聊天，限长 200                                 |
| S→C  | `room:snapshot` | `{ state, serverNow, members }` | 首次全量                                       |
| S→C  | `room:state`    | `{ state, serverNow }`          | 控制或心跳                                     |
| S→C  | `room:presence` | `{ members }`                   | 成员变化                                       |
| S→C  | `room:chat`     | `{ message }`                   | 广播                                           |
| S→C  | `room:error`    | `{ code }`                      | 房间关闭/无权限                                |

控制事件只允许主持人/联合主持；生产前端对访客锁住播放/暂停/seek 和倍速，只保留音量、字幕、画中画和全屏。当前没有“申请接管/主持人转交”UI，Demo 仍让每个标签页都能操作。

`room:control` 的 `version` 必填：服务端用同一条条件更新匹配 `id` 与 `version` 并递增版本，同一版本的并发控制只有一个成功，其余返回 `CONFLICT`。`room:control` 与 `room:chat` 每次处理前都会重新校验会话；会话因登出、撤销、改密（保留当前会话除外）或过期而失效后，已有连接会收到 `UNAUTHORIZED` 并断开。`GET/POST /api/rooms/:id/messages` 仅房间成员可访问。`room:presence` 当前返回持久化的 `RoomMember` 名单，不代表实时在线观众数。

### 10.4 纠偏策略

| 偏差           | 行为                                                                       |
| -------------- | -------------------------------------------------------------------------- |
| < 150 ms       | 忽略，避免抖动                                                             |
| 150–800 ms     | 目标设计为微调 `playbackRate`；当前实现先保持本地播放，暂未启用 rate nudge |
| > 800 ms       | 硬 seek 到目标时间；若正在缓冲，先显示“同步中”                             |
| 暂停状态不一致 | 以服务端为准 pause/play                                                    |
| 主持人缓冲     | 尚未实现；目标是由服务端广播 `buffering`，所有人暂停等待，恢复后统一 seek  |

生产前端 `useRoomSocketSync` 已接 Socket.IO：

- 房主每 2.2 秒发送一次权威播放状态，服务端递增 `version` 并广播；
- 访客用 `room:ping`/`room:pong` 估算 RTT 和服务端偏移；
- 偏差 >0.8s 时硬 seek，小于阈值保持本地平滑播放；
- 聊天走 `room:chat`，历史通过 `GET /api/rooms/:id/messages` 拉取；
- 断线重连后重新 `room:join` 拉快照。

Demo 的 `useRoomSync` 仍用 BroadcastChannel 模拟同一套语义：主持锁、2.2 秒心跳、0.8 秒纠偏和聊天广播。

### 10.5 迟到加入与自动播放限制

- 迟到者拿到快照后，先 `seek(target)`，再尝试 `play()`。
- 浏览器自动播放策略可能拦截；前端保留海报播放按钮，访客点击后本地播放并立即用最新快照校准。没有单独的“点击加入同步放映”遮罩。
- 主持人离开后的 host 转交、房间无人自动关闭、聊天保留策略尚未实现；当前 presence 是持久化成员名单，不代表实时在线人数。
- 房主/联合主持控制播放；访客锁定播放、暂停、seek 和倍速，仍可调整音量、字幕、画中画和全屏。

---

## 11. 性能与容量

这个规模不需要复杂优化，但以下几点必须有：

1. **媒体尽量走文件服务**：生产由 Caddy `file_server` 直出并在前面配置 `forward_auth`；API 的 `@fastify/static` 会在读文件前校验会话，适合直连或小规模，但字节流会经过 Node 进程。
2. **新入库媒体统一转码为单档 HLS**；历史 direct 源通过回填脚本迁移。未实现重封装，也不做实时转码。
3. **API 响应 <100ms**：单机 Postgres，所有查询走索引；列表分页 24–48 条。
4. **缓存**：番剧详情/日历用 60s 内存缓存；封面 immutable；HLS 分片长缓存。
5. **前端分包**：播放器 hls.js 动态加载；路由级 lazy 可进一步拆分（当前首页 JS 约 138KB gzip）。
6. **图片**：封面本地 `565×800` JPEG（导入时归一化，历史文件用 `scripts/normalize-covers.mjs` 回填），列表懒加载，避免原图直接进页面；演示封面保留 Bangumi 原图尺寸。
7. **数据库连接**：Prisma 连接池 10 足够；不要每个请求新建客户端。
8. **Redis**：只放队列、房间状态、presence；不要当主存储。
9. **限流**：登录失败 5 次/15 分钟/（IP+用户名），另设 20 次/15 分钟/IP 与 10 次/15 分钟/用户名；注册 10 次/小时/IP；搜索引擎 30 次/分钟/用户、聊天 10 条/10 秒/用户。当前认证限流是单进程内存实现，多副本时需改为 Redis 共享计数。
10. **转码队列**：并发 1–2，失败重试 2 次，保留 stderr 最后 200 行便于排障。

### 容量基准

| 指标         | 目标                                        |
| ------------ | ------------------------------------------- |
| 注册用户     | ≤10                                         |
| 日活         | 3–8                                         |
| 峰值并发播放 | 4                                           |
| API QPS      | <10                                         |
| 片库         | 100–300 部 / 2–5 TB                         |
| 转码延迟     | 单集 3–8 分钟（目标；当前 libx264，未实测） |
| 房间同步 P95 | <300 ms                                     |
| 恢复目标     | 数据库 RPO 24h、RTO 1h                      |

---

## 12. 部署方案

### 12.1 硬件选择

| 方案               | 配置                                              | 适合                                      |
| ------------------ | ------------------------------------------------- | ----------------------------------------- |
| 家用小主机（推荐） | N100/N305、16GB、256GB SSD + 8–16TB HDD、千兆内网 | 已有 NAS/家庭宽带；成本最低；iGPU 转码    |
| VPS                | 4 vCPU / 8GB / 500GB NVMe / 大带宽                | 不方便家庭公网；注意流量费与版权风险      |
| NAS Docker         | Synology/QNAP + Docker                            | 已有设备；注意 ARM 兼容与 ffmpeg 硬件加速 |

- 系统盘 SSD 放 Postgres/Redis/代码；媒体盘单独 HDD。
- 内存 16GB 足够：Postgres 2GB、Redis 512MB、Node 1GB、其余给系统和页缓存。
- 配 UPS 或至少定时备份；家庭断电对数据库不友好。

### 12.2 Docker Compose 契约

当前分发冻结为三个同源镜像（`easybangumi-server`、`easybangumi-tools`、`easybangumi-web`）和 Compose 基础/构建 override/生产 overlay 文件：

- `server/docker-compose.yml`：只引用镜像的本地分发；默认启动 web、API、Worker、PostgreSQL、Redis、qBittorrent 与一次性 `init`；无 `.env` 也可启动（`env_file` 可选，`APP_MODE=local`、`NODE_ENV=development`、`COOKIE_SECURE=false`，内部数据库默认口令仅用于私有网络）；`init` 默认只运行 `npx prisma migrate deploy`，api/worker 等待其成功完成及 PostgreSQL/Redis 健康，web 等 API 健康；本地 API 确保固定 `admin/admin` 管理员（正常 HttpOnly Session），禁用注册/邀请码/改密；web 只绑定回环 `127.0.0.1:${WEB_PORT:-8080}:80`，API 只绑定 `127.0.0.1:${API_PORT:-3000}:3000`；无宿主机源码、`web/dist`、Caddyfile 或演示数据挂载；`--profile tools` 保留为显式迁移 + 管理员 bootstrap，本地默认流程不需要它。
- `server/docker-compose.build.yml`：源码 checkout 的构建 override，只添加 `build:`；api/worker 使用 `server/Dockerfile` 的 `runtime`，init/tools 使用 `tools`，web 使用 `web/Dockerfile`；构建上下文为仓库根（项目目录在 `server/`，因此 `context: ..`），基础分发包保持 image-only。源码启动命令：`docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build`（仓库根）或 `server/` 内 `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`。
- `server/docker-compose.prod.yml`：叠加后强制 api/worker/init/tools 为 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`；通过 `${VAR:?}` 强制要求显式 `APP_DOMAIN`（真实 HTTPS 主机名）、`POSTGRES_PASSWORD` 与 8–128 位 `ADMIN_PASSWORD`；`init` 覆盖为立即退出 0 的 no-op（不自动迁移生产库，只保持 api/worker 依赖有效），生产先显式运行 `--profile tools run --rm tools` 完成迁移与管理员 bootstrap；web 用 `!override` 发布 80/443（含 UDP/QUIC）用于 Caddy TLS。
- Release 产物必须为三个镜像固定同一个 `EASYBANGUMI_VERSION`；GHCR 发布/版本流水线仍待后续实现。Docker CI 门禁（三镜像构建、local/production Compose 校验与本地模式 smoke 脚本）由 `Docker / build, compose, smoke` 执行并保持 required check 名称。仓库不提供开发用 Compose，主机开发继续使用 `npm run dev`（默认 production 模式）；公开多租户/开放注册未实现，属于后续独立路线。

目标拓扑草图：

```text
postgres:16-alpine, redis:7-alpine, qbittorrent   # internal network only
init   = ghcr.io/monsteer714/easybangumi-tools:${EASYBANGUMI_VERSION}    # local default: prisma migrate deploy only
api    = ghcr.io/monsteer714/easybangumi-server:${EASYBANGUMI_VERSION}   # node dist/main.js
worker = ghcr.io/monsteer714/easybangumi-server:${EASYBANGUMI_VERSION}   # node dist/worker.js
tools  = ghcr.io/monsteer714/easybangumi-tools:${EASYBANGUMI_VERSION}    # --profile tools: migrate + bootstrap admin (prod; init no-op there)
web    = ghcr.io/monsteer714/easybangumi-web:${EASYBANGUMI_VERSION}      # baked web/dist + web/Caddyfile
```

完整契约、本地命令与未验证边界见 [engineering/docker.md](./engineering/docker.md) 与 [engineering/local-mode.md](./engineering/local-mode.md)。

Caddy 目标草图（生产 TLS + 媒体鉴权；当前本地网络仍可不启用 `forward_auth`）：

```caddyfile
fanyu.example.com {
  encode zstd gzip

  handle /api/* {
    reverse_proxy api:3000
  }

  handle /socket.io/* {
    reverse_proxy api:3000
  }

  handle_path /media/* {
    forward_auth api:3000 {
      uri /api/auth/verify
    }
    root * /srv/media
    file_server
    header Cache-Control "private, max-age=31536000, immutable"
  }

  handle /assets/* {
    root * /srv/web
    file_server
  }

  handle {
    root * /srv/web
    try_files {path} /index.html
    file_server
  }
}
```

> 这段 Caddy 配置是目标形态，生产 TLS 与 `forward_auth` 尚未在本仓库验证。web 镜像内置的 `web/Caddyfile` 仍直接提供 `/media/*`，只能在可信私有网络使用；`/assets/*` 只做静态文件服务，缺失资源返回 404，其余路由回退 `index.html`。`/media/*` 必须保留 `forward_auth`（或改为反代到 API）；直接 `file_server` 会绕过 API 的媒体会话检查。启用鉴权后还应把静态媒体的缓存策略改为 `private` 或重新评估 `public` 缓存，避免共享缓存复用私有媒体。

### 12.3 域名、访问与 TLS

- 首选：**Cloudflare Tunnel** 或 **Tailscale Funnel** 暴露站点，源站不开放端口。
- 私人小圈建议 **Tailscale**：朋友装 Tailscale 后直接访问内网域名，安全、无公网攻击面。
- 若走公网：Cloudflare 代理 + 仅允许邀请邮箱的 Access 策略；Caddy 只接受 Cloudflare IP。
- 不要在公网暴露 qBittorrent WebUI；不要把 API 的直接端口映射出去。
- 备份文件不要放在 Web 根目录。

### 12.4 备份与恢复

| 数据             | 频率       | 方式                        | 保留  |
| ---------------- | ---------- | --------------------------- | ----- |
| PostgreSQL       | 每日 03:30 | `pg_dump -Fc` → 本地 + 异地 | 30 天 |
| 配置/密钥        | 变更时     | 加密后存密码管理器          | 长期  |
| 封面/元数据      | 每周       | restic 增量                 | 8 周  |
| 媒体/HLS         | 不备份     | 可从原片重转（或放弃）      | -     |
| qBittorrent 配置 | 每周       | 配置目录打包                | 8 周  |

恢复演练：新机器拉代码 → 起 Postgres → `pg_restore` → 起 API/Worker → 挂媒体盘；目标 1 小时内恢复。

---

## 13. 安全与合规

- 站点完全私有：邀请制、关闭注册、`robots.txt` 拒绝索引，必要时加 Access 层。
- 密码 Argon2id；登录失败限速；会话可撤销；管理员操作记审计日志。
- 所有写接口校验 Zod schema；禁止把用户输入拼进 ffmpeg 参数或文件路径。
- 磁力/RSS 只允许 `magnet:` 和 `http(s):`；限制解析域名（可选），避免 SSRF 访问内网。
- qBittorrent、Postgres、Redis 不暴露公网；Redis 设密码并只监听容器网络。
- CSP：`default-src 'self'; media-src 'self' blob:; img-src 'self' data:; connect-src 'self' wss:;`。
- 日志不记录密码、cookie、完整磁力链接（可记录 infohash）。
- 私人使用，不对外分发；请遵守当地版权法规，控制访问范围。

---

## 14. 可观测性

- **日志**：pino JSON；请求 ID 贯穿 API → Worker；转码保留 stderr 尾部。
- **健康检查**：`/health`（API）、`/health/worker`（最近心跳）、Caddy 探活。
- **任务面板**：BullMQ Board（仅内网）或自建任务页（当前前端 `/manage` 已有 UI）。
- **指标**：Uptime Kuma 监控站点/API；资源用 `docker stats` + Netdata 足够。
- **告警**：磁盘 >85%、备份失败、任务连续失败、站点 5 分钟不可用 → Telegram/邮件。
- 不需要 Prometheus + Grafana 全家桶，除非以后扩容。

---

## 15. 开发与上线路线

### Phase 0 · 前端原型（已完成）

- [x] 首页 / 番剧库 / 详情 / 播放 / 放映室 / 追番 / 入库管理
- [x] 响应式布局、深色设计系统
- [x] 自定义播放器（HLS 动态加载、快捷键、进度、画中画；Demo 本地弹幕）
- [x] 本地追番与进度持久化
- [x] BroadcastChannel 多标签同步放映
- [x] Bangumi 真实数据与本地封面

### Phase 1 · 可用的最小后端（约 1 周）

- [x] 邀请码注册、登录、会话
- [x] Prisma schema + 迁移；导入种子番剧
- [x] 番剧列表/详情/搜索、追番、进度 API
- [x] 前端目录/详情/播放页元数据、登录会话、追番状态、播放源与进度写回接入 API
- [ ] Caddy + 媒体鉴权 + TLS；目标环境验证
- [x] ffmpeg HLS 转码 Worker（新入库统一单档 HLS；已用本地真实媒体验证）

### Phase 2 · 自动化入库（约 1–2 周）

- [x] qBittorrent 集成、磁力任务、去重（本地 qBittorrent 5.3.1 实测；公网 tracker/peer 未验证）
- [x] 启发式文件名识别 + Bangumi 匹配 + 人工确认（本地自动匹配置信度 1.0；Bangumi 实网未验证）
- [x] BullMQ Worker、任务状态轮询（SSE 未实现）
- [x] RSS 订阅与自动下载（15 分钟调度；Mikan 真实订阅单条验证，批量/聚合规模未验证）
- [x] ffmpeg HLS 流水线（单档；新入库统一 HLS，历史 direct 通过回填迁移）
- [x] 文本字幕提取与 WebVTT 转换（内挂/外挂；图形字幕忽略，GBK 探测未实现）
- [ ] trickplay/雪碧图（字段预留，尚未生成）
- [ ] 原片/HLS 定时清理（仅有 cleanup job 常量，未排程）

### Phase 3 · 放映室与打磨（约 1 周）

- [x] Socket.IO 房间、快照、控制权限、时钟同步（前后端已接入；本地双浏览器验证，实网未验证）
- [ ] 主持人转移、房间超时关闭、聊天保留策略
- [x] 前端接入 Socket.IO（本地双浏览器已验证；多设备实网未验证）
- [x] 聊天落库、200 字长度限制（后端）
- [x] API 健康检查
- [ ] 备份脚本、Uptime Kuma 等监控

### 验收标准

- 新番从磁力链到可播放的 HLS 入库 <30 分钟（转码）。
- 任意已入库剧集，首帧 <2 秒（局域网/同城）。
- 连续播放 2 小时无内存增长、无音画不同步。
- 放映室 4 人同时观看，P95 偏差 <300ms；断线重连后 5 秒内追平。
- 每日备份成功，恢复演练通过。

---

## 16. 前端与本方案的对应关系

| 架构能力       | 当前实现位置                                 | 替换点                                                             |
| -------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| 路由与页面骨架 | `web/src/App.tsx`、`pages/`                  | 保持                                                               |
| 设计系统       | `web/src/styles/*.css`                       | 保持                                                               |
| 播放器         | `web/src/components/player/VideoPlayer.tsx`  | 已接 API 播放源；文本字幕已生成并可切换，trickplay 未生成          |
| 弹幕层         | `web/src/components/player/DanmakuLayer.tsx` | 当前不做弹幕系统；仅保留 Demo 本地层                               |
| 同步逻辑       | `web/src/lib/useRoomSocketSync.ts`           | Socket.IO 生产同步；Demo 使用 `useRoomSync.ts` 的 BroadcastChannel |
| 追番/进度      | `web/src/context/LibraryContext.tsx`         | 追番状态 API + 乐观更新；进度本地优先 + API 写回，逐集历史未读取   |
| 番剧数据       | `web/src/data/bangumi.seed.json`             | 默认只读 API；demo 模式才启用 seed                                 |
| 入库 UI        | `web/src/pages/ManagePage.tsx`               | 管理员已接 API；非 demo 模式不再展示 mock 数据                     |
| 封面           | `web/public/covers/*.jpg`                    | API `coverPath` 优先；`/media/covers/*` 公开                       |

### 演示内容开关

- `DEMO_HLS` / `DEMO_MP4`（Big Buck Bunny 测试流）只在 `VITE_DEMO_MODE=true` 时使用。
- `bangumi.seed.json`、mock 任务/评论/房间同样由 `VITE_DEMO_MODE` 控制；生产构建默认关闭。
- 放映室生产前端使用 Socket.IO；Demo 模式仍使用 BroadcastChannel。多设备实网和主持人转交尚未验证。

---

## 17. 常见问题

**Q：为什么不用 Jellyfin / Emby / Plex？**
A：它们适合媒体库浏览，但“追番日历、Bangumi 评分、磁力自动入库、同步放映室、自定义 UI”很难无缝集成。可以用 Jellyfin 做兜底播放端，但本项目的体验重点是自己掌控的 Web 端。

**Q：为什么不用 WebRTC 同步？**
A：片源已经在服务器上，浏览器各自拉 HLS 即可，只需要同步时间轴。WebRTC 会引入 NAT 穿透、带宽和复杂度，完全不划算。

**Q：为什么不用 P2P 做种？**
A：qBittorrent 已经很成熟；再写一个 BT 客户端是巨大的工程量。API 只负责调度。

**Q：10 个用户需要 Redis 吗？**
A：严格说可以只用一个 Postgres（pg-boss）和内存房间；但 Redis 让队列、presence、房间快照更简单，单机资源占用很小，推荐保留。

**Q：可以用 SQLite 吗？**
A：可以，10 个用户完全够。但 Prisma + SQLite 在并发写入（进度、任务、房间）和迁移上不如 Postgres 稳；如果确定永远单机，SQLite 也是合理选择。本文默认 Postgres，方便备份和未来迁移。

**Q：视频放对象存储还是本地？**
A：片库不大、朋友固定，本地 HDD 最便宜；VPS 部署时用 S3 兼容存储 + 预签名 URL 或 CDN。播放器只认 URL，切换成本低。

---

## 18. 参考资料

- Bangumi API：<https://bangumi.github.io/api/>
- hls.js：<https://github.com/video-dev/hls.js/>
- qBittorrent WebAPI：<https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-4.1)>
- ffmpeg HLS：<https://ffmpeg.org/ffmpeg-formats.html#hls-2>
- Socket.IO：<https://socket.io/docs/v4/>
- Caddy `forward_auth`：<https://caddyserver.com/docs/caddyfile/directives/forward_auth>

---

> 架构不是一次性写死的。先让“能稳定看番”这条主链路跑通，再逐步加入自动化和同步房间；这个规模最重要的是**简单、可恢复、一个人能维护**。
