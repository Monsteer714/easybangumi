# EasyBangumi Requirements

> Status: **Frozen v1 — 2026-12-17 (amended 2026-12-18)**
> Scope: product requirements for the implemented local personal-site mode and the target public multi-tenant site.
> Change control: changing a frozen requirement requires a new issue/PR that updates this document and records the reason; implementation must not silently diverge from it.
> Amendment 2026-12-18: adds optional Bangumi account linking and one-way collection/progress export (`connect-into-bangumi`, §4.8); Phases 0-5 are implemented with fake-client tests and live OAuth refresh/v0 write verification was observed on 2027-01-01 with explicit remaining boundaries (see `docs/architecture/bangumi-sync-verification.md`).
> Related frozen docs: [ARCHITECTURE.md](./ARCHITECTURE.md), [engineering/ci-roadmap.md](./engineering/ci-roadmap.md), [engineering/gaps.md](./engineering/gaps.md).

## 1. 产品目标

EasyBangumi 是一个以番剧目录、追番进度、媒体入库/转码播放和同步放映室为核心的自托管应用。冻结目标包含同一代码库下的两种部署形态：

1. **Local personal site（已实现）**
   - 用户拿到分发版或 clone 仓库后，一条命令在本机启动完整的个人站点：web、API、Worker、PostgreSQL、Redis、qBittorrent。
   - 默认只绑定回环地址，使用显式 local 模式与固定 `admin` / `admin` 登录，正常 HttpOnly Session 认证。
   - 不需要 `.env`、管理员 bootstrap 或演示数据；数据库迁移在 local 启动时自动完成。
   - 不开放注册、邀请码创建、改密；镜像不含演示番剧/封面；番剧和封面由用户自己导入。
2. **Public multi-tenant site（规划中，未实现）**
   - 面向公众、邀请/审批制公测的多租户站点：一个平台内包含多个 workspace 租户。
   - 平台 `platform_admin` 统一策划全局番剧目录、媒体、RSS/磁力入库和平台运营；所有 workspace 成员可浏览/播放全站番剧。
   - workspace 提供成员协作边界：共享追番库、每成员独立播放进度、workspace 放映室与成员管理。
   - 首版部署目标为单区域、单 VPS、单 API 实例的 production Compose；上线前必须有 staging、TLS、备份、监控与恢复演练。

两种形态共用同一套领域模型目标；local 是单 workspace 部署，public 在后续阶段引入 workspace schema 与平台管理能力。另规划可选的 Bangumi 账号绑定与观看进度单向同步（§4.8，Phase 0–5 已实现并记录基础 live 验证，剩余边界见验证文档），不改变现有登录/注册方式。

## 2. 术语

| 术语                                                        | 定义                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `local` 模式                                                | `APP_MODE=local`。显式本地非生产认证模式，固定 `admin/admin`，单默认 workspace，禁用注册/邀请/改密。                                                               |
| `production` 模式                                           | `APP_MODE=production`（默认）。现有邀请制管理员认证与安全 Cookie 规则；也是 host 开发默认。                                                                        |
| `platform_admin`                                            | 平台级管理员：管理全局目录/媒体、RSS/磁力入库、平台邀请、重置码、用户/workspace 禁用与删除。                                                                       |
| Workspace（租户）                                           | 成员协作边界：共享追番库、每成员独立进度、放映室、成员/邀请与配额。                                                                                                |
| Workspace owner / admin / member                            | workspace 内角色：owner 唯一；admin 协助管理成员、设置与放映室；member 使用站点与放映室。                                                                          |
| 全局番剧目录/媒体                                           | 平台唯一维护的 `Anime` / `Episode` / `MediaSource` 与对象存储媒体，所有 workspace 成员可见。                                                                       |
| 旧单租户数据                                                | 引入 workspace schema 前的现有数据库：全局目录/媒体、按用户 library/progress、全局任务/RSS、按 host 的 Room。                                                      |
| Bangumi 账号绑定（Phase 0–5 实现，基础 live 已验证）        | 已登录用户通过 Bangumi OAuth 关联个人 Bangumi 账号；仅用于单向导出收藏状态和已完成章节，不等同于 Bangumi 登录/注册。                                               |
| `BangumiSyncOutbox`（Phase 0–5 实现，基础 live 验证已记录） | PostgreSQL 中的事务性待同步事件表；与本地业务数据同事务写入，由 `bangumi` Worker 异步写入 Bangumi（2027-01-01 观察到真实 v0 写入与刷新轮换，剩余边界见验证文档）。 |

## 3. 角色与权限

| 能力                                                                | platform_admin                | workspace owner               | workspace admin                     | workspace member | 匿名/guest                 |
| ------------------------------------------------------------------- | ----------------------------- | ----------------------------- | ----------------------------------- | ---------------- | -------------------------- |
| 浏览全站番剧/播放媒体                                               | 是                            | 是（所属 workspace 成员身份） | 是                                  | 是               | 否（MVP 不开放匿名/guest） |
| 使用 workspace 共享追番库                                           | 仅所属 workspace              | 是                            | 是                                  | 是               | 否                         |
| 写入个人播放进度                                                    | 仅所属 workspace              | 是                            | 是                                  | 是               | 否                         |
| 创建放映室并作为 host 控制                                          | 是                            | 是                            | 是                                  | 是               | 否                         |
| 管理本 workspace 房间                                               | 全局处置                      | 是                            | 是                                  | 否               | 否                         |
| 成员/邀请/workspace 设置                                            | 全局禁用/删除                 | 是                            | 是（不含转移所有权/删除 workspace） | 否               | 否                         |
| 访问 `/manage`、RSS/磁力入库、全局任务                              | 是                            | 否                            | 否                                  | 否               | 否                         |
| 平台邀请码、密码重置码、用户/workspace 禁用                         | 是（MVP 先 API/CLI，UI 后续） | 否                            | 否                                  | 否               | 否                         |
| 创建额外 workspace                                                  | 是                            | 是                            | 是                                  | 是（按用户配额） | 否                         |
| 绑定个人 Bangumi 账号并单向同步（Phase 0–5 实现，基础 live 已验证） | 是（仅本人账号）              | 是（仅本人账号）              | 是（仅本人账号）                    | 是（仅本人账号） | 否                         |

约束：

- `platform_admin` 与 workspace 角色完全分离；local 模式的 `admin/admin` 只是 local 单 workspace 的 owner，**不是**平台超管。
- 初始 `platform_admin` 由 production `tools` 镜像显式 admin bootstrap（强环境变量密码）创建，默认不自动拥有 workspace。
- MVP 不设 workspace `guest` / `viewer` 角色；匿名/guest 访问以后另行设计。

## 4. 功能需求

### 4.1 Local personal site（已实现并验证）

- **FR-LOCAL-01 模式隔离**：`APP_MODE=local` 必须同时满足 `NODE_ENV != production` 且 `COOKIE_SECURE=false`；无效组合导致启动失败。`APP_MODE=production` 保留现有 production Cookie 规则与邀请/管理员认证。host `npm run dev` 默认 production 模式。
- **FR-LOCAL-02 本地登录**：保留登录页与正常 HttpOnly Session；local 模式接受固定 `admin` / `admin`，确保真实 `admin` 用户（角色 ADMIN、Argon2id hash）存在，不需要 `ADMIN_PASSWORD`；已有非管理员用户保留且可用自己的密码登录。
- **FR-LOCAL-03 能力开关与禁用接口**：local 模式对 `/api/auth/register`、`/api/auth/invites`、`/api/auth/change-password` 返回 403；公开 `GET /api/auth/config` 返回 `{ mode, registrationEnabled, inviteCreationEnabled, passwordChangeEnabled }`；前端隐藏注册入口/标签/文案，后端仍强制拦截。
- **FR-LOCAL-04 一条命令启动**：本地分发 Compose 只引用三镜像（server/tools/web），不需要 `.env` 或手动 tools/bootstrap；`init` 一次性服务只执行 `prisma migrate deploy`；api/worker 等待 init 成功及 PostgreSQL/Redis healthy；web 等 api healthy；web 默认只绑定回环 `127.0.0.1:${WEB_PORT:-8080}:80`，API 只绑定 `127.0.0.1:${API_PORT:-3000}:3000`。
- **FR-LOCAL-05 源码 checkout 构建**：新增只含 `build:` 的 `server/docker-compose.build.yml` override，支持从仓库根或 `server/` 构建三镜像；分发基础 Compose 保持 image-only。
- **FR-LOCAL-06 生产 overlay 隔离**：production overlay 强制 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`，通过 `${VAR:?}` 强制显式 `POSTGRES_PASSWORD`、`ADMIN_PASSWORD`、`APP_DOMAIN`；production `init` 为 no-op，迁移/管理员 bootstrap 仍显式通过 `tools` profile。
- **FR-LOCAL-07 无演示数据**：镜像、本地 Compose 初始化、tools 镜像不包含/不导入 demo 番剧 JSON 或封面；仓库开发 seed 仅保留为 host 命令。

### 4.2 认证、邀请与账号（public beta 目标）

- **FR-AUTH-01 平台邀请注册**：public beta 仅邀请/审批制。`platform_admin` 创建一次性平台邀请码（有过期时间）；用户凭平台邀请码设置 username/password/display name，服务端创建账号并自动创建默认个人 workspace（用户为 owner）。beta 不要求 email。
- **FR-AUTH-02 Workspace 邀请**：workspace owner/admin 创建一次性、有过期时间的 workspace 邀请码；仅已注册用户可兑换加入为 member；owner 可后续提升为 admin；邀请码不用于创建平台账号。
- **FR-AUTH-03 密码重置**：无 email beta 阶段，`platform_admin` 为用户生成一次性重置 token/link（数据库存 hash、短 TTL 如 1 小时、单次使用）；用户打开链接无需登录即可设置新密码。机制可复用于未来 email 找回。
- **FR-AUTH-04 未来开放注册**：beta 后增加 email 验证、密码找回、可选 GitHub/Google OAuth；未实现前不得开放自助注册。
- **FR-AUTH-05 会话与安全**：沿用 Argon2id、HttpOnly+Secure+SameSite=Lax Session、会话撤销、显式 `production` Cookie 守卫；`platform_admin` 与 workspace 角色分离；local 弱口令只能存在于显式 local 模式。
- **FR-AUTH-06 管理能力交付顺序**：public beta 的平台邀请、reset token、用户/workspace 禁用与删除先通过 API/CLI 提供；`/manage` 的平台管理 UI 后续补充。workspace 成员/设置/房间管理在 `/workspace/settings` 等 workspace 界面提供；`/manage` 只对 `platform_admin` 开放。

### 4.3 Workspace 与租户边界（public beta 目标）

- **FR-WORKSPACE-01 多租户模型**：同一数据库共享 schema，租户数据按 workspace 隔离；用户可加入多个 workspace；每个用户可在配额内创建额外 workspace（默认每用户最多 3 个），注册自动创建个人 workspace。
- **FR-WORKSPACE-02 角色**：workspace 角色 `owner`（唯一）、`admin`、`member`；平台角色与 workspace 角色分开；MVP 无 guest/viewer。
- **FR-WORKSPACE-03 所有权与生命周期**：owner 可重命名 workspace、邀请/移除成员、提升/降级 admin、转移所有权、删除非个人 workspace（明确确认后级联删除其 library/progress/rooms/invites）；每个用户至少保留一个个人 workspace（不能删除最后一个个人 workspace）。
- **FR-WORKSPACE-04 平台处置**：`platform_admin` 可 disable/suspend 用户或 workspace（阻止登录/写入，数据保留）并执行显式硬删除/封禁（确认后级联清理）。
- **FR-WORKSPACE-05 配额**：平台默认 ≤100 账号、≤20 活跃 workspace、全局最多 4 个并发下载/转码任务、平台媒体总容量 200GB；workspace 默认 ≤10 成员、≤10 放映室；所有数值来自可配置项而非硬编码。
- **FR-WORKSPACE-06 隔离执行**：应用层所有租户查询必须带 workspace 作用域并有跨租户隔离测试；Postgres RLS 作为后续加固项，不得在未实现前宣称已有数据库级隔离。

### 4.4 全局目录、追番库与放映室（public beta 目标）

- **FR-CATALOG-01 全局目录**：`Anime`、`Episode`、`MediaSource` 为平台全局共享；所有 workspace 成员可浏览全站番剧并播放可用媒体；不同 workspace 不复制番剧元数据。
- **FR-CATALOG-02 入库控制**：public 模式只有 `platform_admin` 可通过 `/manage` 添加 RSS 订阅/磁力入库及维护平台目录；workspace owner/admin/member 均不能访问 `/manage`、不能提交磁力/RSS 请求、不能上传媒体或提交外链抓取；MVP 不提供成员目录/条目请求 UI。
- **FR-LIBRARY-01 共享库与独立进度**：`LibraryEntry` 属于 workspace（成员共享维护）；`WatchProgress` 按 `workspace_id + user_id + episode_id` 保存，每个成员续播进度独立。
- **FR-ROOM-01 放映室归属**：Room 归属 workspace；任意 workspace member 可创建房间并成为 host 控制播放；workspace owner/admin 可查看、关闭、删除本 workspace 内所有房间、管理 co-host；只有该 workspace 成员可加入（房间码/链接限本 workspace）；平台管理员可全局处置。
- **FR-ROOM-02 权限隔离**：非 workspace 成员不能通过房间码/ID 加入或读取房间；跨 workspace 管理/访问必须返回拒绝并通过隔离测试。

### 4.5 媒体管线、存储与配额（public beta 目标）

- **FR-MEDIA-01 对象存储**：public 生产使用私有 S3-compatible 对象存储（首版单区域单 VPS Compose 内的 MinIO 服务，后续可切托管 S3/R2）；媒体对象按平台目录键存储，bucket 不公开；local 模式使用文件系统 adapter，业务经统一存储接口访问。
- **FR-MEDIA-02 媒体交付**：public 媒体（HLS playlist/分片/字幕等）经同源 `/api/media/*` API 端点交付；端点校验 HttpOnly session cookie 与登录用户的 workspace 成员关系，支持 HTTP Range，HLS 相对路径自动携带 cookie；不额外要求 token query。Caddy 不得直接 `file_server /media/*` 暴露 public 媒体。
- **FR-MEDIA-03 转码**：Worker 在临时本地盘下载/转码，成功后上传产物到私有对象存储，临时文件清理；保持现有单档 HLS、文本字幕转 WebVTT、ASS 简化为纯文本、内嵌 PGS 提取为 `.sup` 位图字幕的边界；其余位图字幕忽略。
- **FR-MEDIA-04 媒体配额**：平台媒体总容量/全局并发下载转码受配置约束并记录用量；workspace 不拥有独立媒体容量配额，只限制成员/房间等租户行为。
- **FR-MEDIA-05 内嵌 PGS 位图字幕（已实现：当前单租户/local）**：转码时从 `hdmv_pgs_subtitle` 流无损复制 `.sup`，并用 ffprobe 校验其为 PGS 流且 packet 数 > 0；通过 `format: 'pgs'` 字幕轨下发给前端，由 `libpgs` canvas overlay 渲染并跟随播放/暂停/seek/倍速同步，保留原始样式与语言轨道。支持的内嵌文本/PGS 字幕全部处理失败时该集标记 `FAILED`，至少一条成功则警告并 `READY`，源本身无字幕流保持 `READY`。不做 PGS OCR、文本转换、烧录或 VobSub/DVB-SUB 等其他位图格式；已知限制：PGS canvas 不进入原生 PiP，iPhone 原生视频全屏可能无法显示，位图字幕不可搜索/复制；已有已 `READY` 剧集需重新转码，不提供字幕 backfill 命令。

### 4.6 数据迁移（public beta 前置阶段目标）

- **FR-MIGRATION-01 旧单租户映射**：引入 workspace schema 时，现有单租户数据库迁移为一个默认共享 workspace：原 ADMIN 成为 owner，其余现有用户成为 member；现有 `LibraryEntry` 合并进该 workspace 共享库；`WatchProgress` 保留按用户；现有 Room 归该 workspace；全局 `Anime`/`Episode`/`MediaSource` 保持全局共享。新 public 注册用户各自创建个人 workspace。
- **FR-MIGRATION-02 迁移安全**：迁移前必须有备份与一次性 migration 文档/不可逆说明；迁移测试覆盖旧数据保留、workspace 归属、local 单默认 workspace 兼容；不得在迁移中静默删除用户/房间/进度。

### 4.7 Local 与 public 的隔离

- **FR-MODE-01 模式硬锁**：local 弱默认凭据与固定管理员只能由显式 `APP_MODE=local` 启用；production/public 配置禁止启用 `APP_MODE=local`；local 默认只绑定回环。public 多租户模式与 local 单 workspace 模式必须在模式校验和测试中显式区分。
- **FR-MODE-02 共用镜像**：local/public 使用同一组版本化构建产物与服务拓扑 contract；部署差异由 Compose/env/模式配置表达，不为 local 单独 fork 长期分支。

### 4.8 Bangumi 账号绑定与进度单向同步（Phase 0–5 已实现；基础 live 验证已记录）

- **FR-BGM-01 绑定范围**：仅已登录用户可在账号菜单绑定/解绑本人 Bangumi 账号；不提供 Bangumi 登录或注册，不改变邀请制认证、`User` 注册流程或 `APP_MODE=local` 的固定 `admin/admin` 登录。所有登录用户（local 的 `admin` 与 production 邀请用户）均可使用，匿名/guest 不可用。
- **FR-BGM-02 OAuth 授权流程**：采用 OAuth 2.0 authorization code 流程；authorize、token 与 API base URL 均可配置，默认使用官方 `https://bgm.tv/oauth/*` 与 `https://api.bgm.tv`；`redirect_uri` 必须与 Bangumi 应用后台完全一致；`write:collection` 权限在应用后台配置。服务端生成 32 字节随机 `state`，数据库只存 SHA-256 hash（含 `userId`、同源相对 `returnTo`（默认 `/`）、10 分钟 TTL），回调原子消费并校验同一登录会话；成功/失败均 302 返回校验过的 `returnTo` 并带固定结果查询参数：成功为 `bangumi=linked|reauth`，失败为 `bangumi=error&bangumiError=state|session|disabled|denied|provider|conflict|exchange|save`（保留原 query 并覆盖旧 `bangumi` 参数）；无效 state 回退 `/`，会话失配/缺失带 `session` 且不消费 state；token 不进入 URL、前端存储或日志。
- **FR-BGM-03 路由与 UI 契约**：新增受会话保护的 `POST /api/auth/bangumi/start`（返回 `{ authorizeUrl }`；未绑定或 `NEEDS_REAUTH` 可发起，已绑定 `ACTIVE` 返回 409；`returnTo` 可省略默认 `/`，非法返回 400）、`GET /api/auth/bangumi/callback`（顶层回调，校验并消费 state）、`GET /api/auth/bangumi/status`（返回 `{ enabled, linked, bangumiUsername, lastSyncAt, lastError, pendingCount, failedCount, needsReauth }`；`pendingCount=PENDING+PROCESSING`、`failedCount=FAILED`；未配置时 `enabled=false` 但其余字段仍按 DB 真实值返回）、`POST /api/auth/bangumi/unbind`（幂等 200 `{ ok: true }`，未配置时仍允许）与 `POST /api/auth/bangumi/retry`（未配置 503、未绑定 404、`NEEDS_REAUTH` 409；重置当前 ACTIVE 账号全部 `FAILED` 事件为 `PENDING` 并返回 `{ requeued }`）；不新增页面路由。前端在账号菜单中展示绑定/解绑、同步状态与错误、待同步/失败数量、手动“重试同步”及 `NEEDS_REAUTH` 重新授权入口；未配置 OAuth 时隐藏入口且不阻塞启动（start/retry 返回 503，callback 302 带 `disabled`）。
- **FR-BGM-04 Token 存储与重绑**：`BangumiAccount` 以本地 `userId` 与 Bangumi 稳定数字 `bangumiUserId` 双向唯一；`access_token`/`refresh_token` 使用 `BANGUMI_TOKEN_ENCRYPTION_KEY` 做 AES-256-GCM 加密并以 `v1:` 版本前缀存储，刷新轮换后的 token 原子回写。全部 OAuth 配置缺失时禁用功能，部分配置或密钥非法时启动 fail-fast。单密钥轮换后旧密文失效或 access/refresh token 解密失败的账号标记 `NEEDS_REAUTH` 并要求重新授权（v1 不做 keyring）。Worker 在 token 60 秒内到期时预先刷新，刷新按账号单飞并用旧密文 CAS 回写（响应缺 `refresh_token` 保留旧密文、缺 `expires_in` 置空）；缺 refresh token、刷新被拒（400/401/403）或刷新后仍 401 标记账号 `NEEDS_REAUTH`，刷新 429/5xx/网络超时按临时错误退避。已绑定同账号重新授权更新 token 并保留未处理 outbox，同时在同一事务内把全部 `FAILED` 事件重置为 `PENDING`（保留 `seq`）、清空 `lastError`（新 token 响应缺 `refresh_token` 时保留旧密文），提交后 best-effort 入队全部 `PENDING` 与重置的 `FAILED` 行；已绑定 `ACTIVE` 时重新发起绑定由 start 返回 409；回调换绑到其他 Bangumi 用户或该 `bangumiUserId` 已绑其他本地用户时不改库并返回 `conflict` 结果，必须先解绑；解绑删除本地绑定、token、该用户未完成的 `BangumiOAuthState` 并级联删除该账号全部 outbox，不回滚 Bangumi 已写入数据。
- **FR-BGM-05 单向同步语义**：仅支持 EasyBangumi → Bangumi，单向导出追番收藏状态与已完成章节；不支持从 Bangumi 导入或双向同步、删除 Bangumi 收藏、取消已看章节、部分播放位置同步或自动补标 `1..N` 集。状态映射为 `LibraryEntry: WATCHING/WISH/DONE → Bangumi collection type 3/1/2`；已有 `WISH` 条目在观看进度被接受后提升为 `WATCHING` 并先同步 type 3。仅当服务端接受写入后 `WatchProgress.completed=true`（显式完成或 `position/duration >= 0.90`）才产生已看同步；同一集重复完成只同步一次，只标记当前完成的那一集章节为 type 2；不自动把全部看完改成 `DONE`，仅同步用户显式状态变更。Worker 处理 `EPISODE_WATCHED` 时先按本地条目当前状态 upsert 远端收藏（若处理时本地条目已不存在则取消事件且不创建远端收藏），再仅以 `{ episode_id: [bangumiEpisodeId], type: 2 }` 标记该集，绝不写 `ep_status`、不前缀补标 `1..N`、不创建本地条目。
- **FR-BGM-06 本地追番门控**：移除“观看自动追番”；没有 `LibraryEntry` 时观看只保存 `WatchProgress`，不创建 `LibraryEntry`、不产生同步事件；只有服务端存在 `LibraryEntry` 时才产生 Bangumi 同步事件（判断在服务端，不依赖前端）。播放页通过既有 playback ready 响应中的 `progress` 字段恢复当前用户该集进度（包括未追番章节），客户端只在串流准备完成时读取，不新增进度读取路由。取消本地追番删除本地 `LibraryEntry` 并把该番剧未处理 outbox 事件标记为 `CANCELLED`，不回滚 Bangumi 已写数据。用户后来才追番时，在创建 `LibraryEntry` 的同一事务里补生成该番剧所有已完成集数的同步事件，不补部分播放位置；已完成集数按 `WatchProgress.completed=true` 或 `position/duration >= 0.90` 判定（阈值调整前写入的旧行不改写，读取与补同步按同一规则推导）。
- **FR-BGM-07 事务性 Outbox 与异步执行**：本地业务表变更与 `BangumiSyncOutbox`（`COLLECTION_STATUS`/`EPISODE_WATCHED`，状态 `PENDING/PROCESSING/DONE/FAILED/CANCELLED`，含顺序号、attempts、nextAttemptAt、lastError）在同一 PostgreSQL 事务提交；提交后 API 按受影响的 outbox `seq` 以确定性 jobId `bangumi-sync-${seq}` 非阻塞 best-effort 入队 `bangumi` 队列（入队失败不影响响应），PostgreSQL outbox 是事实来源、Redis 只负责唤醒/调度。只对存在 `BangumiAccount` 的用户记录 outbox；`NEEDS_REAUTH` 暂停投递而不是事件记录。Worker（Phase 5，`bangumi` 队列 `concurrency=1`，job `attempts=1`）仅在同一账号不存在更小 `seq` 的 `PENDING/PROCESSING` 事件时原子 claim 并处理单行，仅在 Bangumi 成功后于同一事务标 `DONE` 并更新账号 `lastSyncAt`、清空 `lastError`；终态行不阻塞后续事件，终态成功或失败后 best-effort 入队该账号下一到期 `PENDING` 行。Worker 启动时及每 60 秒 sweep 一次：恢复超过 10 分钟的陈旧 `PROCESSING`（≤4 次按 60/120/240/480 秒退避回 `PENDING`，第 5 次失败标 `FAILED`），按 `seq` 顺序重入队最多 500 条到期的 `PENDING` 行并跳过 `NEEDS_REAUTH` 账号；OAuth 未配置时跳过投递保持 `PENDING`；Redis/入队失败仅记录日志。投递为至少一次，消费必须幂等；临时错误（429/5xx/网络超时）指数退避最多 5 次并尊重 `Retry-After`，永久错误（非 401 4xx、缺映射、畸形事件）立即标 `FAILED` 并展示原因；`NEEDS_REAUTH` 时当前事件 `FAILED`、账号标记并暂停其余 `PENDING`；失败原因截断 ≤500 字符且不含密钥。手动 retry 与同一账号重新授权会把该账号全部 `FAILED` 事件重置为 `PENDING`（保留 `seq`、attempts 清零）并 best-effort 入队重置的 `FAILED` 加现有 `PENDING` 行；retry 的 `requeued` 只计重置的 `FAILED` 数。账号 `pendingCount`/`failedCount` 仍由 outbox 状态统计；`/api/admin/system/status` 的 `QueueSnapshot` 仍只含 acquisition/transcode/maintenance，不含 bangumi 队列计数，由 outbox/账号计数、worker heartbeat 与日志反映。
- **FR-BGM-08 章节映射与回填**：`Episode.bangumiEpisodeId` 可空且唯一；目录同步与回填共用同一套主线集数规则（`type` 为 0/未提供，集数优先 `ep` 否则 `sort` 且为正有限数，重复集数先出现胜出，按集数排序），Bangumi episode `id` 仅接受 `1..2147483647` 的整数。目录同步创建时写入有效 ID 或 null，更新时有效 ID 写入/覆盖（Bangumi 目录为准），缺失或非法 ID 时不写入字段，绝不把已有有效 ID 清成 null。提供显式、幂等、可重复执行的手动命令 `npm run bangumi:backfill-episodes -- [--dry-run] [--limit N]`（仅源码 checkout；迁移、seed、应用启动绝不调用），处理所有 `bangumiId != null` 且存在本地 Episode 的 Anime（按 slug 升序，--limit 取前 N 个；无 `bangumiId` 或无本地集的跳过并计数），按 `(animeId, Episode.number)` 精确匹配并只写 `bangumiEpisodeId`，不创建/修改其它字段、不应用 `episodeOffset`、provisional 本地集可匹配；已有相同 ID 计 `alreadyMapped`，null→ID 计 `updated`，不同非空 ID 覆盖计 `replaced`，无有效匹配计 `unmatched` 并保持 null；每个 Anime 的事务写入，Bangumi/DB/唯一约束错误仅使该 Anime 计入 `failedAnime` 并继续其它 Anime。汇总输出 `processed/updated/replaced/alreadyMapped/unmatched/failedAnime/skippedNoBangumiId/skippedNoLocalEpisodes`，仅 `failedAnime > 0` 时 exit 1；CLI 复用配置的 API base URL、User-Agent 与共享 Redis 限流桶（本地 fallback），结束时关闭连接且不输出 token/secret。缺少映射的同步事件由 Worker 置 `FAILED` 并展示原因，不静默跳过（Phase 5 已实现，fake-client 测试）。
- **FR-BGM-09 验证、限制与范围**：2027-01-01 在本地未提交环境凭证下记录了真实 OAuth 绑定/状态、默认 `https://bgm.tv/oauth/access_token` 刷新轮换（返回 7 天 `604800s` 有效期，新 access token 通过 `/v0/me`）、`https://api.bgm.tv` v0 集合 `POST { type }`（202，保留既有字段）、精确章节 `PATCH { episode_id, type: 2 }`（204）、章节归属校验（400）、worker 实际投递及账号 `lastSyncAt`/`lastError` 更新；脱敏证据、复现 runbook 与未实测边界见 `docs/architecture/bangumi-sync-verification.md`。未实测边界包括浏览器授权拒绝/状态错误/同账号重授权/冲突/解绑、缺 `write:collection` scope、真实 429/`Retry-After`、无集合创建与无集合章节写入、`ep_status` 变更重算及全量真实回填；不得把未实测行为标为已验证。未来 workspace 共享 `LibraryEntry` 与个人 Bangumi 账号同步的归属冲突需在 workspace 设计阶段重新定义。

## 5. 非功能需求

### 5.1 安全

- **NFR-SEC-01**：所有密码使用 Argon2id；Session 使用 HttpOnly Cookie，生产要求 Secure；登录/重置/邀请流程不得记录明文口令或完整 token。
- **NFR-SEC-02**：public 所有租户数据查询必须 tenant-scoped，并有自动化跨租户读写/越权测试；`platform_admin` 权限与 workspace 角色分离。
- **NFR-SEC-03**：媒体对象与 MinIO 仅内部网络可达；public 媒体播放必须经 API 会话/workspace 鉴权；不接受公网直出私有媒体卷。
- **NFR-SEC-04**：不提交密钥/`.env`；Compose production 必须显式提供强凭据；CI 临时 env 仅用一次性测试值。
- **NFR-SEC-05**：未来安全扫描（依赖审计、CodeQL、SBOM、镜像扫描）进入上线前/持续门禁，具体 CI 阶段/门禁见 [engineering/ci-roadmap.md](./engineering/ci-roadmap.md)。

### 5.2 可靠性与数据保护（public beta 上线前最低要求）

- **NFR-REL-01**：PostgreSQL 定期 dump 并至少完成一次空库恢复演练，记录 RPO/RTO；MinIO 媒体桶备份到独立存储并验证可恢复。
- **NFR-REL-02**：外部 uptime/HTTPS health 探针与告警；API/Worker 日志持久化、脱敏；配额与关键配置可观测。
- **NFR-REL-03**：production Compose 服务不暴露 PostgreSQL、Redis、MinIO、qBittorrent 到公网；web/Caddy 负责 TLS 入口。
- **NFR-REL-04**：public beta 部署为单区域单 VPS、单 API 实例、单 Worker、单 MinIO/Postgres/Redis 的 Compose 拓扑；必须文档化单实例假设，多副本前需先解决共享限流/锁与 Socket.IO Redis adapter。

### 5.3 发布、可复现与合规

- **NFR-REL-05**：后续 GHCR release/tag 流水线从同一 commit 构建并发布三个固定版本镜像（server/tools/web）；PR CI 不 push 镜像；release artifact 固定 `EASYBANGUMI_VERSION`，不依赖浮动 latest。
- **NFR-REL-06**：public 上线前必须存在 staging 环境：真实域名 TLS、显式生产凭据、MinIO、迁移/恢复 smoke 通过后，再用同一版本镜像晋升 production；invite beta 在 staging 通过后开放。
- **NFR-COMP-01**：邀请/审批制 beta 只上线自有/合法授权/演示内容；站点提供 Terms/Privacy/举报与下架联系方式占位，public 默认 `noindex`；管理员审核的 RSS/磁力导入必须接受版权/滥用责任边界并保留运营处置能力。

## 6. 产品范围边界（不做）

- 不做多码率/ABR/质量切换或按会话转码；播放保持单档 HLS。
- 文本字幕转 WebVTT；ASS/SSA 效果简化为纯文本；不做 JASSUB/libass 渲染；内嵌 PGS 位图字幕仅无损提取为 `.sup` 并在前端 canvas 渲染，不做 PGS/VobSub OCR、烧录或文本转换；VobSub/DVB-SUB 等其他位图字幕仍忽略。
- 不做后端弹幕系统；生产不展示 danmaku 入口（仅保留历史 demo 本地层）。
- public beta 不做普通用户上传媒体、外链抓取、租户磁力/RSS 请求、目录/条目请求 UI、公开匿名/guest 访问、开放自助注册（email/OAuth 后续阶段）、计费/支付。
- Bangumi 集成（Phase 0–5 已实现，基础 live 验证已记录、剩余边界见验证文档）仅限已登录用户绑定个人 Bangumi 账号并单向导出收藏状态/已完成章节；不做 Bangumi 登录/注册、从 Bangumi 导入或双向同步、部分播放位置同步、`1..N` 自动补标、自动 `DONE`/取消已看、删除 Bangumi 收藏或观看自动追番。
- 首版不做多区域/Kubernetes/多 API 副本 HA、CDN/多架构发布、RLS（作为后续加固）。
- 不提供开发用 Compose；源码开发用 host `npm run dev`。

## 7. 验收总则

- 需求只有在干净 checkout 的 CI/指定 staging 环境中实际执行并观察通过，且文档记录命令、配置、失败诊断与未验证边界后，才可标为 Done/Verified；否则只能标为 Planned/Unverified。
- CI 阶段/门禁与自动化验收见 [engineering/ci-roadmap.md](./engineering/ci-roadmap.md)；功能需求验收见本文件与 [ARCHITECTURE.md](./ARCHITECTURE.md)；现状与未实现项见 [engineering/gaps.md](./engineering/gaps.md)。
- 冻结文档与实现冲突时，必须先更新需求/架构文档并说明影响，再修改实现。
