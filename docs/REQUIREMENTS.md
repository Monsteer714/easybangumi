# EasyBangumi Requirements

> Status: **Frozen v1 — 2026-12-17**
> Scope: product requirements for the implemented local personal-site mode and the target public multi-tenant site.
> Change control: changing a frozen requirement requires a new issue/PR that updates this document and records the reason; implementation must not silently diverge from it.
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

两种形态共用同一套领域模型目标；local 是单 workspace 部署，public 在后续阶段引入 workspace schema 与平台管理能力。

## 2. 术语

| 术语                             | 定义                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `local` 模式                     | `APP_MODE=local`。显式本地非生产认证模式，固定 `admin/admin`，单默认 workspace，禁用注册/邀请/改密。          |
| `production` 模式                | `APP_MODE=production`（默认）。现有邀请制管理员认证与安全 Cookie 规则；也是 host 开发默认。                   |
| `platform_admin`                 | 平台级管理员：管理全局目录/媒体、RSS/磁力入库、平台邀请、重置码、用户/workspace 禁用与删除。                  |
| Workspace（租户）                | 成员协作边界：共享追番库、每成员独立进度、放映室、成员/邀请与配额。                                           |
| Workspace owner / admin / member | workspace 内角色：owner 唯一；admin 协助管理成员、设置与放映室；member 使用站点与放映室。                     |
| 全局番剧目录/媒体                | 平台唯一维护的 `Anime` / `Episode` / `MediaSource` 与对象存储媒体，所有 workspace 成员可见。                  |
| 旧单租户数据                     | 引入 workspace schema 前的现有数据库：全局目录/媒体、按用户 library/progress、全局任务/RSS、按 host 的 Room。 |

## 3. 角色与权限

| 能力                                        | platform_admin                | workspace owner               | workspace admin                     | workspace member | 匿名/guest                 |
| ------------------------------------------- | ----------------------------- | ----------------------------- | ----------------------------------- | ---------------- | -------------------------- |
| 浏览全站番剧/播放媒体                       | 是                            | 是（所属 workspace 成员身份） | 是                                  | 是               | 否（MVP 不开放匿名/guest） |
| 使用 workspace 共享追番库                   | 仅所属 workspace              | 是                            | 是                                  | 是               | 否                         |
| 写入个人播放进度                            | 仅所属 workspace              | 是                            | 是                                  | 是               | 否                         |
| 创建放映室并作为 host 控制                  | 是                            | 是                            | 是                                  | 是               | 否                         |
| 管理本 workspace 房间                       | 全局处置                      | 是                            | 是                                  | 否               | 否                         |
| 成员/邀请/workspace 设置                    | 全局禁用/删除                 | 是                            | 是（不含转移所有权/删除 workspace） | 否               | 否                         |
| 访问 `/manage`、RSS/磁力入库、全局任务      | 是                            | 否                            | 否                                  | 否               | 否                         |
| 平台邀请码、密码重置码、用户/workspace 禁用 | 是（MVP 先 API/CLI，UI 后续） | 否                            | 否                                  | 否               | 否                         |
| 创建额外 workspace                          | 是                            | 是                            | 是                                  | 是（按用户配额） | 否                         |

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
- **FR-MEDIA-03 转码**：Worker 在临时本地盘下载/转码，成功后上传产物到私有对象存储，临时文件清理；保持现有单档 HLS、文本字幕转 WebVTT、ASS 简化为纯文本、忽略位图字幕的边界。
- **FR-MEDIA-04 媒体配额**：平台媒体总容量/全局并发下载转码受配置约束并记录用量；workspace 不拥有独立媒体容量配额，只限制成员/房间等租户行为。

### 4.6 数据迁移（public beta 前置阶段目标）

- **FR-MIGRATION-01 旧单租户映射**：引入 workspace schema 时，现有单租户数据库迁移为一个默认共享 workspace：原 ADMIN 成为 owner，其余现有用户成为 member；现有 `LibraryEntry` 合并进该 workspace 共享库；`WatchProgress` 保留按用户；现有 Room 归该 workspace；全局 `Anime`/`Episode`/`MediaSource` 保持全局共享。新 public 注册用户各自创建个人 workspace。
- **FR-MIGRATION-02 迁移安全**：迁移前必须有备份与一次性 migration 文档/不可逆说明；迁移测试覆盖旧数据保留、workspace 归属、local 单默认 workspace 兼容；不得在迁移中静默删除用户/房间/进度。

### 4.7 Local 与 public 的隔离

- **FR-MODE-01 模式硬锁**：local 弱默认凭据与固定管理员只能由显式 `APP_MODE=local` 启用；production/public 配置禁止启用 `APP_MODE=local`；local 默认只绑定回环。public 多租户模式与 local 单 workspace 模式必须在模式校验和测试中显式区分。
- **FR-MODE-02 共用镜像**：local/public 使用同一组版本化构建产物与服务拓扑 contract；部署差异由 Compose/env/模式配置表达，不为 local 单独 fork 长期分支。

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
- 文本字幕转 WebVTT；ASS/SSA 效果简化为纯文本；不做 JASSUB/libass 渲染、不做 PGS/VobSub 位图 OCR/burn-in/转换。
- 不做后端弹幕系统；生产不展示 danmaku 入口（仅保留历史 demo 本地层）。
- public beta 不做普通用户上传媒体、外链抓取、租户磁力/RSS 请求、目录/条目请求 UI、公开匿名/guest 访问、开放自助注册（email/OAuth 后续阶段）、计费/支付。
- 首版不做多区域/Kubernetes/多 API 副本 HA、CDN/多架构发布、RLS（作为后续加固）。
- 不提供开发用 Compose；源码开发用 host `npm run dev`。

## 7. 验收总则

- 需求只有在干净 checkout 的 CI/指定 staging 环境中实际执行并观察通过，且文档记录命令、配置、失败诊断与未验证边界后，才可标为 Done/Verified；否则只能标为 Planned/Unverified。
- CI 阶段/门禁与自动化验收见 [engineering/ci-roadmap.md](./engineering/ci-roadmap.md)；功能需求验收见本文件与 [ARCHITECTURE.md](./ARCHITECTURE.md)；现状与未实现项见 [engineering/gaps.md](./engineering/gaps.md)。
- 冻结文档与实现冲突时，必须先更新需求/架构文档并说明影响，再修改实现。
