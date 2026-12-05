# EasyBangumi

> 私人追番、媒体入库与同步放映的全栈项目。
>
> 前端、NestJS API、BullMQ Worker、PostgreSQL/Redis、HLS 转码和 Socket.IO 放映室均已落地；代码与仓库变更经过独立审查（文档提交豁免）。

前端提供首页、番剧库、详情、自定义播放器、追番进度、放映室和入库管理。
后端提供会话认证、目录/刮削、追番进度、播放源、Socket.IO 放映室、磁力/RSS 入库和 ffmpeg 转码 Worker。
完整设计与部署说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 和 [server/README.md](server/README.md)。

| 首页 | 播放页 |
| --- | --- |
| ![首页](docs/preview-home.jpg) | ![播放页](docs/preview-watch.jpg) |

| 放映室 | 入库管理 |
| --- | --- |
| ![放映室](docs/preview-rooms.jpg) | 打开 `/manage` 查看完整流程 UI |

---

## 已经实现

### 追番体验

- **首页**：继续观看（带进度和剩余时长）、本季新番、放映室。
- **番剧库**：关键词、类型、连载状态、排序筛选，条件写进 URL，可分享。
- **番剧详情**：Bangumi 评分、排名、简介、追番、分集网格、已看状态、相关推荐、评论。
- **我的追番**：在看 / 想看 / 已看完，追番日历按星期展示，自动定位到今天。
- **继续观看**：进度保存在浏览器，下次打开直接续播；播放超过 95% 视为看完。

### 后端

- **认证**：管理员邀请制、Argon2id、HttpOnly Session Cookie、登录限流、会话撤销。
- **目录**：Bangumi 搜索/条目/分集同步、封面本地化、放送日历、评分与标签。
- **追番**：在看/想看/已看完、进度幂等保存、继续观看、统计。
- **播放**：MediaSource 状态机、HLS/直连播放地址、字幕/trickplay 字段。
- **放映室**：REST + Socket.IO 房间、主持人控制、版本号防乱序、聊天、时钟同步。
- **入库**：磁力校验与去重、RSS/Atom 订阅、qBittorrent WebAPI、文件名识别、人工确认。
- **Worker**：BullMQ 队列、下载轮询、ffprobe/ffmpeg HLS 转码、失败状态与错误截断。
- **部署**：Prisma migration、seed、Dockerfile、Docker Compose、Caddy 示例。

### 播放器

- HLS（hls.js 动态加载）+ MP4 回退，1080P 演示源。
- 自定义控制条：拖拽进度、缓冲显示、音量、倍速、画中画、全屏。
- 键盘快捷键：`Space / K` 播放暂停，`← →` 5 秒，`↑ ↓` 音量，`F` 全屏，`M` 静音。
- 断点续播、自动保存进度、播完下一话。
- 弹幕层：演示弹幕 + 本地发送、开关、暂停时冻结。
- 移动端适配：点击视频显隐控制台、双击全屏。

### 放映室

- 房间列表、邀请码加入、创建房间（选番 / 选集 / 命名）。
- 放映室播放器 + 聊天 + 成员列表 + 同步指标。
- **本地同步已可用**：基于 BroadcastChannel，同一浏览器打开两个标签页进入同一房间，播放、暂停、拖动进度和聊天都会互相同步。
- 同步逻辑按生产协议设计：主持人心跳、权威时间轴、0.8 秒纠偏阈值、访客偏差显示；替换 Socket.IO 时保留同样接口即可。

### 入库管理

- 磁力链输入、自动刮削确认、下载/转码任务队列、RSS 订阅、完整流水线说明。
- 管理员登录后读取真实任务/RSS/统计，并调用磁力提交、重试、确认匹配和 RSS 同步接口。
- 匿名或非管理员仍为可交互 UI 原型：新磁力任务只模拟“解析 → 下载 → 转码 → 做种”的状态流转，不会触发真实下载。
- 真实下载、转码与刮削由后端 worker 执行（qBittorrent + ffmpeg + Bangumi API）。

---

## 快速开始

要求：Node.js **20.19+**（Vite 7 的最低要求；推荐 22 LTS）。

```bash
cd web
npm install
npm run dev
```

打开终端提示的地址，默认 `http://localhost:5173`。
想在手机或局域网设备上预览，用 `npm run dev -- --host`。

```bash
npm run build       # 类型检查 + 生产构建
npm run preview     # 预览构建产物
npm run typecheck   # 只做 TypeScript 检查
```

### 后端

需要 PostgreSQL 16、Redis 7、Node.js 20.19+；媒体入库还需要 ffmpeg/ffprobe 和 qBittorrent。

```bash
cd server
cp .env.example .env       # 配置数据库、Redis、管理员密码、媒体目录
npm install
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run build              # 构建 dist，Worker 从这里启动
npm run dev                # API，默认 http://localhost:3000/api
npm run start:worker       # 另一个进程：BullMQ Worker
```

更完整的本地/Docker 说明见 [server/README.md](server/README.md)。

### 刷新 Bangumi 演示数据（可选）

```bash
# 在仓库根目录
NODE_USE_ENV_PROXY=1 node scripts/fetch-bangumi.mjs
```

- 默认拉取 15 部番剧的条目、分集标题、评分与封面。
- 封面会下载到 `web/public/covers/`，并自动压缩到 800px。
- 如果本机没有代理，可以去掉 `NODE_USE_ENV_PROXY=1`。
- 需要 Node 18+ 的原生 `fetch`。

---

## 演示说明

`web/` 是可独立运行的演示前端：目录列表/详情、登录会话、追番状态、API 片源和入库任务/RSS 已接入真实 API，失败时回退演示数据；播放进度本地优先，API 播放时写回服务端；放映室仍使用本地状态。

| 能力 | 前端演示 | 真实后端 |
| --- | --- | --- |
| 番剧数据 | 目录列表/详情/首页/放映室优先 API，失败回退 seed | Postgres + Bangumi 刮削入库 |
| 登录 / 会话 | `/login` 调用真实 API，HttpOnly Cookie | PostgreSQL + 会话表 |
| 封面 | `web/public/covers/` | `/media/covers/` |
| 追番状态 | 登录后调用 `/api/library`，匿名时本地演示 | PostgreSQL + API |
| 播放进度 | 本地优先，API 片源就绪时写回 `/api/progress` | Postgres + API |
| 放映室同步 | BroadcastChannel（同浏览器多标签） | Socket.IO 房间服务 |
| 任务队列 | 管理员登录后任务/RSS 来自 `/api/admin`，匿名演示 | BullMQ + qBittorrent + ffmpeg |
| 视频 | 登录后优先 `/api/playback`，未就绪回退演示片源 | 本机 HLS（Caddy 直出） |

- 登录且后端片源就绪时播放 API HLS；否则回退 Big Buck Bunny 演示片源。
- 后端已经实现真实数据库、Redis 队列、HLS 转码和 API；Bangumi/qBittorrent 的实网行为、Docker 镜像构建和生产 TLS 仍需在目标环境验证。
- 当前 Caddy 媒体示例未启用鉴权；正式暴露到公网前必须接入 `/api/auth/verify` 或私有网络。
- `/manage` 在匿名/非管理员时只改变前端状态；管理员登录后会调用 `/api/admin`，可能启动真实下载/转码。
- 番剧条目与封面来自 [Bangumi](https://bgm.tv/)，版权归原作者与制作方所有，仅用于私人项目演示，请勿公开分发。

---

## 页面地图

| 路由 | 说明 |
| --- | --- |
| `/` | 首页 |
| `/login` | 登录 / 邀请码注册 |
| `/browse` | 番剧库，支持 `?q=&genre=&status=` |
| `/anime/:slug` | 作品详情 |
| `/watch/:slug/:ep` | 播放页 |
| `/rooms` | 放映室列表 / 创建房间 |
| `/rooms/:id` | 放映室 |
| `/library` | 我的追番 + 放送日历 |
| `/manage` | 磁力、RSS、刮削、任务队列 UI |
| `*` | 404 |

### 试试这些

1. 首页点“继续观看”，再把播放器拖到任意位置，回到首页看进度条。
2. 打开 `/rooms/frieren-night`，再开一个标签页进入同一地址：一边播放/暂停/拖动，另一边会跟随；发一条聊天试试。
3. 进入 `/rooms?create=1` 创建一间新房，用邀请码从另一标签页加入。
4. 在 `/manage` 粘贴一条 `magnet:` 链接加入队列，观察任务状态流转。
5. 手机宽度打开，底部导航、追番日历与卡片的响应式布局。

---

## 项目结构

```text
fanyu/
├── AGENTS.md
├── README.md
├── docs/
│   ├── ARCHITECTURE.md          # 完整架构方案
│   ├── commit-review.md         # 独立提交审查门禁
│   └── preview-*.jpg
├── scripts/
│   ├── fetch-bangumi.mjs        # Bangumi 演示数据 + 封面抓取
│   └── commit-review/           # 门禁库与测试
├── .opencode/
│   ├── agents/commit-reviewer.md
│   └── plugins/commit-review/
├── server/                      # NestJS API + Worker + Prisma
│   ├── src/
│   ├── prisma/
│   ├── Dockerfile
│   └── docker-compose.yml
└── web/
    ├── public/covers/           # 本地化番剧封面
    └── src/
        ├── components/
        │   ├── player/          # VideoPlayer + DanmakuLayer
        │   ├── AnimeCard.tsx
        │   ├── RoomCard.tsx
        │   └── ...
        ├── context/             # 追番/进度、Toast
        ├── data/                # Bangumi seed、mock 房间/任务
        ├── lib/
        │   ├── useRoomSync.ts   # BroadcastChannel 同步演示
        │   ├── media.ts         # 演示片源
        │   └── format.ts
        ├── pages/               # 9 个页面（含 404）
        ├── styles/              # tokens / 组件 / 页面样式
        └── types.ts
```

---

## Agent 提交审查

仓库包含独立的 commit review gate：非文档豁免的 agent `git commit` 会先被拒绝，必须让 `commit-reviewer` 子代理审阅 staged diff 并写入绑定当前 branch / HEAD / diff / command 的 PASS dossier，重试同一命令才会放行。纯文档提交自动豁免；`--no-verify` 是显式绕过，只在用户要求时使用。

- 工作约定：`AGENTS.md`
- 机制说明：`docs/commit-review.md`
- 任务计划：`scripts/plan.mjs`（见 `docs/plan.md`）
- 审查代理：`.opencode/agents/commit-reviewer.md`
- 插件与库：`.opencode/plugins/commit-review/`、`scripts/commit-review/`

```bash
node --test scripts/commit-review/lib.test.mjs .opencode/plugins/commit-review/index.test.js scripts/commit-review/hook-smoke.test.mjs scripts/commit-review/hook.test.mjs
```

首次 commit 被拒绝是正常流程；不要绕过门禁，也不要把 `.agents/state/` 提交进仓库。
每个 commit 建议不超过 2,000 行源代码（新增 + 删除）；超过只是非阻塞提示，不阻止提交。512 KiB 总 diff 仍是硬上限，超过需要用户签发 split waiver。生成文件、文档和二进制资源不计入源代码行数。
仓库已初始化并推送到 [Monsteer714/easybangumi](https://github.com/Monsteer714/easybangumi)。

---

## 架构摘要

完整设计、数据模型、API、同步协议与部署方案见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**。核心决策：

- **模块化单体 + 独立 Worker**：10 个用户不需要微服务；转码/下载不阻塞 API。
- **React SPA + NestJS(Fastify) + Prisma + PostgreSQL + Redis/BullMQ**。
- **qBittorrent WebAPI** 负责磁力/BT；**ffmpeg** 在入库时转 HLS（2 秒分片），能直连/重封装就不转码。
- **Bangumi API** 做元数据主源，AniList 兜底；标题 + 年份 + 集数 + 制作公司打分匹配，置信度低于 0.9 进入人工确认。
- **Socket.IO** 同步放映：服务端权威时间轴、客户端时钟补偿、0.8 秒硬纠偏、150–800ms 倍速微调。
- **单机 Docker Compose** 即可上线：N100/N305 + 8–16TB HDD 是最佳性价比；Caddy 负责 TLS 和媒体文件直出。
- 私人站点不开注册，管理员邀请制 + HttpOnly Session，媒体走鉴权后的静态文件。

### 上线路线

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| Phase 1 | 邀请登录、番剧/追番/进度 API、Caddy + HLS 直出 | 代码已实现；Docker/TLS 未验证 |
| Phase 2 | qBittorrent 入库、识别、Bangumi 刮削、RSS、转码队列 | 代码已实现；qBittorrent/Bangumi 实网未验证 |
| Phase 3 | Socket.IO 放映室、聊天、主持人权限、时钟同步 | 代码已实现 |
| Phase 4 | 备份、监控、字幕/缩略图、清理策略 | 未实现 |

---

## 说明

- 这是私人小圈自托管项目，不面向公开运营；请遵守当地版权法规，不要公开分发片源。
- 项目里的番剧信息来自 Bangumi，封面版权归各自权利人；演示数据可随时替换。
- 若你准备真正上线，先把 README 中的演示片源、mock 任务和 seed 数据替换掉。

下一步是把 `web/` 接入 `server/` 的真实 API，并在目标环境验证 qBittorrent/Bangumi 实网行为、Docker/TLS、备份与监控。
