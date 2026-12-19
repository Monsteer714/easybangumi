# EasyBangumi

> 私人追番、媒体入库与同步放映的全栈项目。
>
> 前端与 NestJS API/BullMQ Worker 的核心链路已落地：目录、认证、追番、播放源与进度写回、入库任务已接入 API；放映室前端已接 Socket.IO 实时同步，Demo 保留 BroadcastChannel。qBittorrent 5.3.1 本地容器、媒体鉴权、Mikan RSS → Bangumi 自动导入 → 后端抓种 → qBittorrent 下载 → 1080p 直连播放已实测；异步 RSS job 与待审核绑定已接入；Bangumi API 搜索/条目同步已实测；三镜像（server/tools/web）与本地分发 Compose 已实现，本地模式支持无需 `.env` 的一键启动与固定 `admin/admin` 登录，源码 checkout 可用 build override 构建；本地分发旧的 loopback HTTP smoke 已验证，本地模式完整运行 smoke 已在本地整合认证实现后通过，GHCR 发布流水线、Caddy/TLS、媒体 `forward_auth` 鉴权与生产部署尚未验证。代码与仓库变更经过独立审查（文档提交豁免）。

前端提供首页、番剧索引、自定义播放器、追番进度、放映室和入库管理；目录、播放页元数据、登录会话、追番状态、播放源/进度写回、管理任务/RSS 和放映室同步已接入 API。
后端提供会话认证、Bangumi 目录、追番进度、播放源、Socket.IO 房间、磁力/RSS 入库和 ffmpeg 转码 Worker；qBittorrent 本地链路、Bangumi API 搜索/同步和 Mikan RSS 自动导入已实测，生产部署尚未验证。
完整设计与部署说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) 和 [server/README.md](server/README.md)。

| 首页                           | 播放页                            |
| ------------------------------ | --------------------------------- |
| ![首页](docs/preview-home.jpg) | ![播放页](docs/preview-watch.jpg) |

| 放映室                            | 入库管理                       |
| --------------------------------- | ------------------------------ |
| ![放映室](docs/preview-rooms.jpg) | 打开 `/manage` 查看完整流程 UI |

---

## 已经实现

### 追番体验

- **首页**：B 站式全宽布局，含顶部搜索/导航/账号入口、自动轮播精选 Banner（使用后端单独保存的原生分辨率封面，缺失时回退普通封面）、番剧索引/类型风格/首播时间卡片、正在追（封面、标题与进度）和移动端适配；首页视觉布局保持不变，深浅主题与全站共享，目录数据契约保持不变。
- **全站顶栏与主题**：非首页路由移除侧边栏与底部导航，统一使用首页风格顶部导航（桌面固定顶栏，统一 64px 高；移动端三行顶栏）；首页和 `/index` 桌面端顶栏固定在顶部，初始透明叠加在 Banner 上，页面滚动超过 64px 后切换为不透明实色，手机端保持现状（`/index` 固定实色顶栏，首页透明顶栏）；深浅主题通过 `ThemeProvider` 全站共享 `easybangumi.home.theme`（默认深色，兼容原首页偏好）。桌面端采用 2560px 居中舞台与固定 px 字号：番剧索引内容区 1160px（左侧 5 列海报 + 右侧 240px 筛选栏，1280 宽同样保持 1160px），追番/放映室列表/入库管理标准 1580px（≥2061px 为 1780px，左右 40px 内边距），我的追番在 ≥2061px 从 7 列增至 8 列，播放页为流式左侧 + 350/411px 侧栏（内容最大约 2136px），放映室与播放页共用同一套宽度与侧栏布局（Demo/API 放映室统一结构，播放器随分辨率缩放），登录页独立居中，404 宽 1160px。页面切换不做整页淡入/上滑，跳转后立即回到顶部；页面内交互动效和首页 Banner 淡入保留。
- **番剧索引**：`/index` 参考 B 站番剧索引；顶部为随机推荐 Banner，从目录中随机抽取带原生高分辨率封面的番剧，直接居中裁切铺满横幅（缺失高分辨率封面的番剧跳过并重抽），每次进入/刷新页面随机切换且避免与上次连续重复，页内筛选/排序/翻页不更换、不自动轮播；点击整条横幅进入该番剧播放页（有观看记录续播，否则第 1 集）。桌面端顶部导航固定在顶部、透明叠加在 Banner 上（约 180px 高并随宽度缩放），页面滚动超过 64px 后切换为不透明实色；手机端使用固定顶部导航并在下方显示约 120px 横幅。顶部排序栏提供追番人数、更新时间、最高评分、播放数量、开播时间，默认追番人数降序，最高评分固定降序、其余可点击切换升/降序；每页 20 部并支持翻页；状态（全部/连载/完结）、年份（当前年份至 2014 的连续选项，含 2021/2020，按 4 列网格对齐）与季度（1月/4月/7月/10月）筛选写入 URL；顶部搜索框回车或点放大镜直接带关键词筛选，不显示下拉建议；手机端筛选收起为按钮。当前目录接口没有真实播放量和更新时间字段，播放数量按评分人数、更新时间按放送星期近似排序；追番人数优先使用热度字段，缺失时回退评分人数。旧 `/browse` 自动跳到 `/index`，旧 `/anime/:slug` 自动跳到对应播放页（有观看记录续播，否则第 1 集）；原作品详情页已移除。
- **我的追番**：追番日历 + 在看/想看/已看完列表，自动定位到今天；列表不显示“我的收藏”标题。
- **继续观看**：进度本地优先，登录后合并 `/api/library` 的最新一条服务端进度；播放超过 95% 视为看完。

### 后端

- **认证**：管理员邀请制、Argon2id、HttpOnly Session Cookie、登录限流、会话撤销。
- **目录**：Bangumi 搜索/条目/分集同步、封面本地化（导入时归一化为 `565×800`）、放送日历、评分与标签。
- **追番**：在看/想看/已看完、进度幂等保存、继续观看、统计。
- **播放**：MediaSource 状态机、单档 HLS 播放地址；新入库媒体统一生成 HLS，历史 direct 源在回填前保留兼容。内挂/外挂文本字幕转 WebVTT，播放器可切换，trickplay 字段预留。
- **放映室**：后端 REST + Socket.IO 房间、主持人控制、版本号防乱序、聊天、时钟同步。
- **入库**：磁力校验与去重、RSS/Atom 订阅、qBittorrent WebAPI、Mikan RSS 自动解析、Bangumi 自动建目/补集、后端抓取 `.torrent`、异步同步 job、待审核绑定/忽略、预绑定下载、启发式识别与人工确认。
- **Worker**：BullMQ 队列、下载轮询、ffprobe/ffmpeg 单档 HLS 转码、失败状态与错误截断。
- **部署**：三镜像（server runtime、迁移+管理员 bootstrap tools、自包含 Caddy web）与本地/生产 Compose 契约；本地分发支持无需 `.env` 的一键启动、本地模式 `admin/admin` 登录和源码构建 override；Docker CI job 覆盖本地模式 smoke 契约。本地模式完整运行 smoke 已在本地整合认证实现后通过；GHCR 发布、媒体鉴权与 TLS 仍未验证。

### 播放器

- HLS（hls.js 动态加载）；新入库媒体统一生成单档 HLS，历史 direct MP4 仅在回填前兼容；不支持多码率自适应。
- 自定义控制条：拖拽进度、缓冲显示、音量、倍速、画中画、全屏。
- 键盘快捷键：`Space / K` 播放暂停，`← →` 5 秒，长按 `→` 临时 2 倍速（画面右上角提示）、松开恢复原倍速，`↑ ↓` 音量，`F` 全屏，`M` 静音。
- 断点续播、自动保存进度、播完下一话。
- 播放页支持宽屏模式：右侧选集移到底部，播放器扩展到内容宽度；字幕文本转 WebVTT，ASS 特效简化，PGS/VobSub 图形字幕忽略。
- 弹幕层：仅 Demo 本地演示；生产不显示入口，当前不做弹幕系统。
- 移动端适配：点击视频显隐控制台、双击全屏。

### 放映室

- 房间列表、邀请码加入、创建房间（选番 / 选集 / 命名）。
- 放映室播放器 + 聊天 + 成员列表 + 同步指标。
- **同步放映已接入**：Socket.IO 房间、服务端权威时间轴、房主/联合主持控制、访客 0.8 秒纠偏、聊天和成员列表实时更新；Demo 模式仍保留 BroadcastChannel 方便单机演示。
- **房间内同步切集**：房主/联合主持可点击同番剧任意集数（未播出/无片源集保留“未播出”标记，切过去显示等待/错误门），所有成员一起切到新集第 0 秒并保持原来的播放/暂停状态，URL 保持 `/rooms/:id`，房间名称与聊天记录保留；普通成员点击提示“只有房主或联合主持可以切换集数”。切集通过 Socket.IO `room:episode` 广播并带 `version` 乐观锁，冲突会重新拉取房间快照。Demo 模式同样支持本地切集并通过 BroadcastChannel 同步到同浏览器标签页，同时在本地记住当前集。
- 同步逻辑按生产协议设计：房主心跳、服务端权威时间轴、0.8 秒纠偏阈值、访客延迟显示；Demo 用 BroadcastChannel 复现同一套接口。

### 入库管理

- 磁力链输入、自动刮削确认、下载/转码任务队列、RSS 订阅、完整流水线说明。
- 管理员登录后读取真实任务/RSS/统计，并调用磁力提交、暂停/继续、重试、删除、确认匹配和 RSS 同步接口。
- 匿名或非管理员仍为可交互 UI 原型：新磁力任务只模拟“解析 → 下载 → 转码 → 做种”的状态流转，不会触发真实下载。
- 真实下载、转码与刮削由后端 worker 执行（qBittorrent + ffmpeg + Bangumi API）；实网行为尚未验证。

---

## 快速开始

要求：Node.js **22.22+**（Vitest 5 与 Vite 8 的最低运行时；推荐 Node 22 LTS 或 24 LTS）。

```bash
npm ci       # 仓库根目录安装 workspace 依赖
cd web
npm run dev
```

> 首页 Banner 使用 API 返回的 `bannerCoverPath`（原生分辨率）。如果 Banner 突然变模糊，通常是 3000 端口仍在运行旧的后端构建：先在 `server/` 重新 `npm run build` 并重启 API，再在仓库根目录运行 `npm run check:banner-api` 检查 `/api/anime` 是否带 `bannerCoverPath` 字段；演示 seed 目录缺少时需在 `server/` 运行 `npm run covers:backfill-banner`。

打开终端提示的地址，默认 `http://localhost:5173`。
想在手机或局域网设备上预览，用 `npm run dev -- --host`。

```bash
npm run build       # 类型检查 + 生产构建
npm run preview     # 预览构建产物
npm run typecheck   # 只做 TypeScript 检查
```

### 后端

需要 PostgreSQL 16、Redis 7、Node.js 22.22+；媒体入库还需要 ffmpeg/ffprobe 和 qBittorrent。

```bash
npm ci                    # 仓库根目录安装 workspace 依赖
cd server
cp .env.example .env       # 配置数据库、Redis、管理员密码、媒体目录
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run build              # 构建 dist，Worker 从这里启动
npm run dev                # API，默认 http://localhost:3000/api
npm run start:worker       # 另一个进程：BullMQ Worker
```

更完整的本地/Docker 说明见 [server/README.md](server/README.md) 与 [docs/engineering/docker.md](docs/engineering/docker.md)。

### Docker 本地分发（镜像 / Compose）

三个镜像来自同一份源码：`easybangumi-server`（API/Worker，仅生产依赖与生成的 Prisma Client）、`easybangumi-tools`（迁移与管理员 bootstrap，不含演示目录/封面）和 `easybangumi-web`（多阶段构建前端 + 内置 Caddyfile 的边缘镜像）。镜像命名为 `ghcr.io/monsteer714/easybangumi-*`；GHCR 发布/版本流水线尚未包含在本仓库，本地验证用临时 tag 构建，发布产物后续应固定 `EASYBANGUMI_VERSION`。

**本地一键启动（分发镜像）**不需要 `.env` 或手写管理员密码：先构建/拉取三个镜像，然后运行：

```bash
# 仓库根目录构建临时 tag，或使用后续发布的固定版本
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .

cd server
EASYBANGUMI_VERSION=ci docker compose up -d
# 或使用固定发布 tag：EASYBANGUMI_VERSION=1.2.3 docker compose up -d
```

打开 `http://127.0.0.1:8080`，使用本地固定账号 `admin` / `admin` 登录。默认只绑定回环地址（web `127.0.0.1:8080`，API `127.0.0.1:3000`），`server/docker-compose.yml` 只引用镜像、没有 `build:`、不挂载宿主机源码、`web/dist`、Caddyfile 或演示数据；首次启动目录为空，不导入演示目录或封面。默认服务中新增一次性 `init`（仅执行 `npx prisma migrate deploy`），api/worker 等 `init` 成功完成且 PostgreSQL/Redis 健康后启动，web 等 API 健康；本地 API 在 `APP_MODE=local` 启动时确保真实管理员 `admin`（Argon2 哈希）存在，无需 `ADMIN_PASSWORD`，也不需要再手动运行 `tools`。本地模式拒绝注册、创建邀请码与改密，登录页隐藏注册入口；`GET /api/auth/config` 返回 `mode=local` 及全部禁用标记。本地固定 `admin/admin` 与内部数据库默认口令只适用于回环/私有网络，绝不能暴露到公网；生产认证行为不变。

**从源码 checkout 本地构建启动**（不改基础分发文件的镜像契约，新增 `server/docker-compose.build.yml` 仅添加 `build:`）：

```bash
# 仓库根目录
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build

# 或在 server/ 目录内等价运行
cd server
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

build override 使用仓库根上下文：api/worker 构建 `server/Dockerfile` 的 `runtime` target，init/tools 构建 `tools` target，web 构建 `web/Dockerfile`；镜像名仍为 `ghcr.io/monsteer714/easybangumi-*:${EASYBANGUMI_VERSION:-latest}`。完整本地模式契约见 [docs/engineering/local-mode.md](docs/engineering/local-mode.md)。

**生产叠加环境**先在 `server/.env`（或进程环境）显式配置真实 HTTPS `APP_DOMAIN`、强 `POSTGRES_PASSWORD` 和 8–128 位 `ADMIN_PASSWORD`（`docker-compose.prod.yml` 通过 `${VAR:?}` 强制要求这些值，不能使用本地默认值），先显式运行 `tools` 完成迁移与管理员 bootstrap，再启动：

```bash
cd server
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

生产 overlay 强制 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`，并将 web 端口切换为发布 80/443（Caddy TLS）；`init` 在生产 overlay 中为立即退出的 no-op，仅用于满足 api/worker 的依赖条件，生产迁移始终由显式 `tools` 命令完成。真实 TLS 签发、媒体 `forward_auth` 与生产部署尚未验证。站点当前不实现公开多租户/开放注册；那属于后续独立工作。

### 刷新 Bangumi 演示数据（可选）

```bash
# 在仓库根目录
NODE_USE_ENV_PROXY=1 node scripts/fetch-bangumi.mjs
```

- 默认拉取 15 部番剧的条目、分集标题、评分与封面。
- 封面会下载到 `web/public/covers/`，保持 Bangumi 原图尺寸；这些是仓库内的演示资产，不参与生产导入的 `565×800` 归一化。
- 如果本机没有代理，可以去掉 `NODE_USE_ENV_PROXY=1`。
- 需要 Node 18+ 的原生 `fetch`。

### 回填历史封面（可选）

生产目录导入在下载封面时自动缩放填充并居中裁剪为 `565×800` JPEG。升级前已经落盘的封面可以用脚本回填：

```bash
# 默认处理 server/storage/covers
node scripts/normalize-covers.mjs

# 也可显式指定其他可访问的封面目录
node scripts/normalize-covers.mjs /path/to/covers
```

- 不要对 `web/public/covers` 运行：演示封面有意保留 Bangumi 原图尺寸，参与演示数据 diff。
- 重新执行 `npm run prisma:seed` 时，种子封面会从 `web/public/covers` 以原图尺寸复制；需要统一尺寸时再运行一次本脚本。
- Docker Compose 的封面位于 `media` 命名卷的 `/srv/media/covers`，宿主机默认看不到；请在挂载了该卷的容器或环境中运行回填脚本。
- 只处理 `.jpg` / `.jpeg`，已是 `565×800` 的文件会跳过。
- 每个文件先写入封面目录下的隐藏 `.tmp` 子目录，成功后再原子替换；失败不会留下半张图。
- 单个文件损坏或转换失败会记录错误并继续处理其余文件，最后以非零状态退出。
- 需要 `ffmpeg` / `ffprobe` 在 `PATH` 中，或设置 `FFMPEG_PATH` / `FFPROBE_PATH`。
- `565` 不能被 JPEG 默认的 4:2:0 色度采样整除，ffmpeg 会输出 `564×800`；脚本与导入处理显式使用 `-pix_fmt yuvj444p`，不要移除。

---

## 生产模式与演示模式

`web/` 默认使用真实 API（`VITE_DEMO_MODE=false`）。目录、播放、追番和入库管理在 API 不可用时展示明确的空/错误状态，不会回退 seed、mock 任务或示例视频。

需要本地演示时，从 `web/` 运行：

```sh
npm run dev:demo
```

或设置 `VITE_DEMO_MODE=true`。演示模式会加载 seed 目录、示例 HLS/MP4、mock 弹幕/评论/放映室/任务。

| 能力        | 默认（生产）                                                               | 演示模式                                       |
| ----------- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| 番剧数据    | `/api/anime`；失败时目录为空并提示                                         | seed 首屏与失败回退                            |
| 封面        | API `coverPath`（`/media/covers/...`）                                     | `web/public/covers/` 或 API                    |
| 登录 / 会话 | `/login` 调用真实 API，HttpOnly Cookie                                     | 同左                                           |
| 追番状态    | 登录后 `/api/library`；匿名使用空本地库                                    | seed 追番/进度                                 |
| 播放        | 登录后只播放 `/api/playback` 返回的 HLS/直连；未登录显示登录提示           | 未就绪回退 Big Buck Bunny                      |
| 放映室      | 登录后使用 Socket.IO 实时同步；首页不展示示例房间，房间内播放真实 API 片源 | BroadcastChannel 本地演示、seed 房间与示例片源 |
| 任务队列    | ADMIN 登录后从 `/api/admin` 读取                                           | 匿名/成员使用 mock 队列                        |
| 可观测性    | `/manage` 显示 worker 心跳、队列计数、DB/Redis 延迟、超时和卡住任务        | 同左                                           |
| 评论/弹幕   | 评论未接入；生产不显示弹幕入口                                             | mock 评论与本地弹幕                            |

- 登录且后端片源就绪时播放 API HLS/直连；匿名时不会播放示例视频。
- `/manage` 只对管理员开放；API 不可用时显示错误，不显示演示任务/订阅。
- 后端已经实现真实数据库、Redis 队列、HLS 转码和 API；Bangumi/qBittorrent 的实网行为、Docker 镜像构建和生产 TLS 仍需在目标环境验证。
- API 的 `/media/covers/*` 公开（封面属于目录元数据）；`/media/originals`、`/media/hls`、字幕与其他播放资源使用会话校验。仓库 web 边缘镜像内置的 `web/Caddyfile` 仍用 `file_server` 直接提供 `/media/*`，会绕过播放资源的检查，因此目前只适用于可信私有网络。启用 `Caddyfile` 中注释的 `forward_auth /api/auth/verify` 或改为反代到 API 前，不要暴露到公网；本地 loopback HTTP 已验证，Caddy/TLS 与媒体鉴权尚未验证。
- 番剧条目与封面来自 [Bangumi](https://bgm.tv/)，版权归原作者与制作方所有，仅用于私人项目演示，请勿公开分发。

---

## 页面地图

| 路由               | 说明                                                    |
| ------------------ | ------------------------------------------------------- |
| `/`                | 首页（B 站式布局，透明叠加顶栏与全宽页壳）              |
| `/login`           | 登录 / 邀请码注册（本地模式隐藏注册）                   |
| `/index`           | 番剧索引：状态/年份/季度筛选、评分排序与翻页            |
| `/browse`          | 旧链接，自动跳转到 `/index`（保留查询条件）             |
| `/anime/:slug`     | 旧链接，自动跳转到对应播放页（有进度续播，否则第 1 集） |
| `/watch/:slug/:ep` | 播放页                                                  |
| `/rooms`           | 放映室列表 / 创建房间                                   |
| `/rooms/:id`       | 放映室                                                  |
| `/library`         | 我的追番（日历 + 列表）                                 |
| `/manage`          | 磁力、RSS、刮削、任务队列 UI                            |
| `*`                | 404                                                     |

### 试试这些

1. 在任意页面切换右上角深/浅主题（全站共享并记住选择），或点击首页轮播缩略图切换 Banner；把番剧加入追番并播放后，回到首页查看“正在追”卡片的封面、标题和进度。
2. 打开 `/rooms/frieren-night`，再开一个标签页进入同一地址：一边播放/暂停/拖动，另一边会跟随；发一条聊天试试。
3. 进入 `/rooms?create=1` 创建一间新房，用邀请码从另一标签页加入。
4. 在 `/manage` 粘贴一条 `magnet:` 链接加入队列，观察任务状态流转。
5. 手机宽度打开，检查三行顶部导航、番剧索引的折叠筛选、追番日历与卡片的响应式布局。

---

## 项目结构

```text
fanyu/
├── AGENTS.md
├── README.md
├── docs/
│   ├── ARCHITECTURE.md          # 完整架构方案
│   ├── REQUIREMENTS.md          # 明确的需求边界
│   ├── parser-engine.md         # 解析引擎架构与迁移路线
│   ├── architecture/download-lifecycle.md # qB 下载快照/删除/状态契约
│   ├── engineering/docker.md     # 三镜像、Compose 与 Caddy 契约
│   ├── engineering/local-mode.md # 本地模式、一键启动与构建 override
│   ├── commit-review.md         # 独立提交审查门禁
│   └── preview-*.jpg
├── scripts/
│   ├── fetch-bangumi.mjs        # Bangumi 演示数据 + 封面抓取
│   ├── normalize-covers.mjs     # 历史封面回填为 565x800
│   └── commit-review/           # 门禁库与测试
├── .opencode/
│   ├── agents/commit-reviewer.md
│   └── plugins/commit-review/
├── server/                      # NestJS API + Worker + Prisma
│   ├── src/
│   ├── prisma/
│   ├── Dockerfile               # server runtime + tools 多阶段
│   ├── docker-compose.yml       # 本地分发（镜像引用，无需 .env）
│   ├── docker-compose.build.yml # 源码 checkout 的 build override
│   └── docker-compose.prod.yml  # 生产 TLS/安全 cookie overlay
└── web/
    ├── Dockerfile               # 前端构建 + Caddy 边缘镜像
    ├── Caddyfile
    ├── public/covers/           # 本地化番剧封面
    └── src/
        ├── components/
        │   ├── player/          # VideoPlayer + DanmakuLayer
        │   ├── AnimeCard.tsx
        │   ├── RoomCard.tsx
        │   └── ...
        ├── context/             # 认证、目录、追番/进度、Toast
        ├── data/                # Bangumi seed、mock 房间/任务
        ├── lib/
        │   ├── useRoomSocketSync.ts # Socket.IO 实时同步
        │   └── useRoomSync.ts   # BroadcastChannel Demo
        │   ├── media.ts         # 演示片源
        │   └── format.ts
        ├── pages/              # 10 个页面（含 404）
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

完整设计、数据模型、API、同步协议与部署方案见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**。工程现状、成熟度与缺口矩阵见 **[docs/engineering/gaps.md](docs/engineering/gaps.md)**，CI 优先级路线见 **[docs/engineering/ci-roadmap.md](docs/engineering/ci-roadmap.md)**，coverage 基线见 **[docs/engineering/coverage-baseline.md](docs/engineering/coverage-baseline.md)**，贡献流程见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。核心决策：

- **模块化单体 + 独立 Worker**：10 个用户不需要微服务；转码/下载不阻塞 API。
- **React SPA + NestJS(Fastify) + Prisma + PostgreSQL + Redis/BullMQ**。
- **qBittorrent WebAPI** 负责磁力/BT；**ffmpeg** 在入库时生成单档 HLS（2 秒分片），不做多码率自适应。新入库媒体统一转 HLS；历史 direct MP4 通过 `npm run hls:backfill` 迁移。
- **Bangumi API** 是当前唯一目录源；文件名使用启发式解析，按标题 70% + 年份 15% + 集数 15% 打分匹配，置信度低于 0.8 进入人工确认；RSS 导入还会接受达到 0.7 且明显领先第二名的 Bangumi 搜索首条结果。未接入 AniList 或 Anitomy。
- **Socket.IO** 同步放映已接前端：服务端权威时间轴、房主心跳、访客 0.8 秒硬纠偏、聊天与成员列表；未接 Redis adapter。
- **单机 Docker Compose** 是目标形态：N100/N305 + 8–16TB HDD；三镜像本地分发 + 源码构建 override + 生产 overlay，Caddy 负责 TLS 和媒体文件直出。本地分发支持零 `.env` 一键启动与本地模式 `admin/admin`；本地模式完整运行 smoke 已在本地整合认证实现后通过；GHCR 发布、生产 TLS、媒体 `forward_auth` 鉴权尚未验证。
- 生产保持邀请制管理员登录与 HttpOnly Session；本地模式（`APP_MODE=local`，仅 `NODE_ENV!=production` 且 `COOKIE_SECURE=false`）使用固定 `admin/admin` 登录并禁用注册/邀请码/改密，不能暴露到公网。API 直连媒体带会话校验，Caddy 直出媒体需先启用 `forward_auth`。

### 上线路线

| 阶段    | 内容                                                | 状态                                                                                                   |
| ------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Phase 1 | 邀请登录、番剧/追番/进度 API、Caddy + HLS 直出      | 登录、目录、追番、进度 API 与前端接入已实现；本地三镜像 Compose smoke 已验证，Caddy/TLS/媒体鉴权未验证 |
| Phase 2 | qBittorrent 入库、识别、Bangumi 刮削、RSS、转码队列 | 代码已实现；qBittorrent/Bangumi 本地链路已实测，生产部署未验证                                         |
| Phase 3 | Socket.IO 放映室、聊天、主持人权限、时钟同步        | 前后端已接入，本地双浏览器验证；多设备实网未验证                                                       |
| Phase 4 | 备份、监控、缩略图、清理策略                        | 未实现（文本字幕已完成）                                                                               |

---

## 说明

- 这是私人小圈自托管项目，不面向公开运营；请遵守当地版权法规，不要公开分发片源。本地模式固定 `admin/admin` 与内部数据库默认口令只能用于回环/可信私有网络，生产必须使用 `docker-compose.prod.yml` 与显式强凭据。
- 项目里的番剧信息来自 Bangumi，封面版权归各自权利人；演示数据可随时替换。
- 若你准备真正上线，先把 README 中的演示片源、mock 任务和 seed 数据替换掉。

下一步是剩余的前端接入（逐集进度读取、账号/管理表单），并在目标环境验证媒体鉴权、Caddy/TLS、GHCR 发布流水线、生产部署、qBittorrent/Bangumi 实网行为、多设备放映室同步、备份与监控。
