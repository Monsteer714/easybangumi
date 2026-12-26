# Local mode（本地模式与一键启动）

> Frozen by GitHub issue #28: <https://github.com/Monsteer714/easybangumi/issues/28>
> 本文记录本地模式的模式保护、本地认证、一键启动、源码构建 override、生产 overlay 约束与验证边界。镜像/Compose 分发契约见 [docker.md](./docker.md)。

## 1. 目标与非目标

本地模式让私人自托管部署在单个 checkout 或发布镜像上即可启动：不需要先编辑 `.env` 或手写管理员密码，不需要手动执行 `tools` 迁移/管理员 bootstrap，登录仍使用正常的 HttpOnly Session 认证，不使用认证绕过、自动登录或 guest 模式。生产模式保持现有邀请制管理员登录、密码规则与管理端行为不变。

非目标（本轮不实现）：公开多租户/workspace 字段、开放注册、邮箱/OAuth/密码重置、公开邀请体系、GHCR 发布流水线与多架构镜像。

## 2. 模式保护：`APP_MODE`

- 新增 `APP_MODE=local|production`，默认 `production`。
- `APP_MODE=local` 必须同时满足 `NODE_ENV !== production` 且 `COOKIE_SECURE=false`；无效组合在环境校验/启动时失败，进程拒绝启动。
- `APP_MODE=production` 保留现有生产 cookie 规则：`NODE_ENV=production` 时必须显式 `COOKIE_SECURE=true`，否则拒绝启动。
- 主机 `npm run dev` 默认仍是 `APP_MODE=production`（普通邀请/管理员语义），`NODE_ENV=development` 仅影响开发 cookie 默认值；需要本地认证语义时须显式设置 `APP_MODE=local`、`COOKIE_SECURE=false` 且 `NODE_ENV!=production`。
- 主机前端 Vite 固定监听 `127.0.0.1:8080`（`strictPort`），与本地 Compose web 入口一致；根目录 `npm run dev` 通过 `concurrently` 同时启动 API 与 web，Worker 仍独立运行。
- 本地 Compose 默认服务显式设置 `APP_MODE=local`、`NODE_ENV=development`、`COOKIE_SECURE=false`；生产 overlay 显式覆盖为 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`。

## 3. 本地认证与能力开关

- 保留登录页与正常 HttpOnly Session Cookie；不存在认证旁路、自动登录或 guest 模式。
- local 模式接受固定账号 `admin` / `admin`，不需要环境变量 `ADMIN_PASSWORD`。API 在 local 模式启动时创建或确保真实的管理员用户（`username=admin`、`role=ADMIN`，使用 Argon2 哈希）；即使已有数据库里的管理员密码不同，固定 `admin/admin` 也能工作。已有非管理员用户不会被删除，仍可用自己的密码登录。
- local 模式禁用以下接口并以 **403** 拒绝：`POST /api/auth/register`（邀请码注册）、`POST /api/auth/invites`（创建邀请码）、`POST /api/auth/change-password`（修改密码）。前端根据能力开关隐藏登录页的注册入口/标签/注册说明。
- 新增公开非敏感接口 `GET /api/auth/config`，返回：

```json
{
  "mode": "local",
  "registrationEnabled": false,
  "inviteCreationEnabled": false,
  "passwordChangeEnabled": false
}
```

local 模式返回 `mode: "local"` 且三个能力开关全部为 `false`；production 模式返回 `mode: "production"` 且三个开关均为 `true`。生产配置下的认证、邀请码注册、管理员 bootstrap 与密码策略不变。

### 本地固定凭据警告

- `admin/admin` 是**公开的固定本地凭据**。local 模式只适用于本机回环或可信私有网络，绝不能直接暴露到公网；如需公开访问，必须使用生产 overlay 与显式强凭据，并评估 TLS/额外访问控制。
- 本地 Compose 的数据库默认口令（`easybangumi-local-only`）同样只用于内部 Docker 网络（PostgreSQL/Redis/qBittorrent 不发布宿主端口）；生产 overlay 通过 `${VAR:?}` 强制要求显式 `POSTGRES_PASSWORD`，不会沿用本地默认值。
- 本地模式仍保留现有用户的正常登录与会话撤销逻辑；它不是给公网多租户使用的认证方案。

## 4. 一键本地启动（分发镜像）

`server/docker-compose.yml` 默认服务即可启动，**不需要 `.env` 文件**：

```sh
# 先构建/拉取三个镜像（本地验证可用临时 tag :ci）
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .

cd server
EASYBANGUMI_VERSION=ci docker compose up -d
```

入口为 `http://127.0.0.1:8080`（默认只绑定回环），使用 `admin` / `admin` 登录。默认行为：

- `env_file` 使用可选 `.env`（`required: false`，Compose v2.24+；本仓库用 Compose 5.8.1 验证），没有 `.env` 也能通过配置校验并启动。
- app 服务环境默认 `APP_MODE=local`、`NODE_ENV=development`、`COOKIE_SECURE=false`；Compose 内覆盖 `DATABASE_URL`、`REDIS_URL`、`MEDIA_ROOT=/srv/media`、`DOWNLOAD_ROOT=/downloads`、`QBITTORRENT_URL=http://qbittorrent:8080`。
- 默认一次性 `init` 服务（tools 镜像，无 profile）只运行 `npx prisma migrate deploy`；`api` 与 `worker` 通过 `depends_on` 等待 `init` 以 `service_completed_successfully` 结束，并等待 PostgreSQL/Redis healthy；`web` 等待 `api` healthy。API 在 local 模式启动时 ensure `admin/admin` 管理员，不需要管理员 bootstrap。
- `tools` 仍保留为 `--profile tools` 的一次性服务（迁移 + `prisma/bootstrap-admin.ts`），本地默认流程不再需要运行它。
- 首次启动目录为空，不导入演示目录/封面；目录与封面通过正常导入流程进入数据库与媒体卷。
- 默认只发布回环端口：web `${WEB_BIND:-127.0.0.1}:${WEB_PORT:-8080}:80`，API `127.0.0.1:${API_PORT:-3000}:3000`；PostgreSQL、Redis、qBittorrent 仅在内部 Docker 网络。

## 5. 源码 checkout 构建 override

分发基础文件保持 image-only，不包含任何 `build:`；新增 `server/docker-compose.build.yml` 只添加构建配置：

```sh
# 仓库根目录
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build

# 或 cd server 后等价运行
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

- Compose 以第一个 Compose 文件所在目录（`server/`）为项目根，override 的 `context: ..` 指向仓库根；两种调用方式解析结果一致。
- 构建 target：api/worker 使用 `server/Dockerfile` 的 `runtime`，init/tools 使用 `tools`，web 使用 `web/Dockerfile`。
- 镜像名仍使用 `ghcr.io/monsteer714/easybangumi-*:${EASYBANGUMI_VERSION:-latest}`；发布产物应固定具体 `EASYBANGUMI_VERSION`，不要依赖浮动 `latest`。

## 6. 生产 overlay 与显式凭据

生产仍使用 `server/docker-compose.yml` + `server/docker-compose.prod.yml`。必须先显式提供真实 HTTPS `APP_DOMAIN`、强 `POSTGRES_PASSWORD`、8–128 位 `ADMIN_PASSWORD`（写在未提交的 `server/.env` 或进程环境；生产 overlay 使用 `${VAR:?}`，缺失即配置失败），然后显式执行 tools 再启动：

```sh
cd server
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

- overlay 覆盖 api/worker/init/tools 为 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`；web 要求 `APP_DOMAIN` 并把端口覆盖为 `80:80`、`443:443`、`443:443/udp`。
- 生产 overlay 中的 `init` 被覆盖为立即退出 0 的 no-op，仅用来满足 api/worker 对 `service_completed_successfully` 的依赖；**生产不会自动迁移**，迁移与管理员 bootstrap 只由显式 `--profile tools run --rm tools` 完成。未先运行 tools 就启动时，API 会面对未迁移数据库并失败，这是有意保留的显式初始化流程。
- 本地弱默认值不会泄漏到生产：`POSTGRES_PASSWORD`、`APP_DOMAIN` 与 `ADMIN_PASSWORD` 都通过 `${VAR:?}` 强制提供。

## 7. CI smoke 覆盖

`.github/workflows/ci.yml` 的 `Docker / build, compose, smoke` job 名称和镜像构建步骤保持不变（本地构建三个 `:ci` 镜像，不推送）。`scripts/ci/docker-smoke.sh`：

- 将 `server/docker-compose.yml` 与 `server/docker-compose.prod.yml` 复制到隔离临时目录，不创建也不依赖 `.env`；
- 用命令环境中的 `EASYBANGUMI_VERSION=ci`、`WEB_PORT`、`API_PORT`、`WEB_BIND=127.0.0.1` 等验证无 `.env` 的 local `docker compose config -q`；
- 用临时占位值 `APP_DOMAIN=ci.example.test`、`POSTGRES_PASSWORD`、`ADMIN_PASSWORD` 验证 production overlay 配置（只传测试占位值，不打印/不提交 `.env`，诊断日志脱敏）；
- 唯一 project name 启动 `postgres redis`，再 `up -d --wait api web` 触发默认 `init` 自动迁移（不手动跑 `tools`/bootstrap），验证 api/web 健康；
- 经 web edge 验证 `GET /api/auth/config` 返回 local 标志、`POST /api/auth/login` 使用 `admin`/`admin` 返回 2xx 且设置 HttpOnly Cookie、携带 Cookie 的 `GET /api/auth/me` 返回管理员用户；
- 保留既有检查：`/` HTML、index 引用的 JS/CSS 2xx 非空且 MIME 正确、SPA 深层路由回退 HTML、缺失 `/assets/*` 返回 4xx 非 HTML、`/api/health` JSON `status=ok`、`/api/anime` 合法 JSON；
- 失败时收集 `docker compose ps -a` 与脱敏日志到 `.docker-smoke-logs`（`SMOKE_LOG_DIR` 可覆盖），始终 `down -v --remove-orphans` 清理并删除临时目录。

## 8. 验证边界与未改变项

当前验证状态：

- 已验证：无 `.env` 的 local Compose 配置校验；生产 overlay 在占位 `APP_DOMAIN`/`POSTGRES_PASSWORD`/`ADMIN_PASSWORD` 下通过并渲染出 `APP_MODE=production`、`NODE_ENV=production`、`COOKIE_SECURE=true`、80/443 端口与 `init` no-op；local 渲染出 `APP_MODE=local`、`NODE_ENV=development`、`COOKIE_SECURE=false`、回环端口与默认 `init` 命令；build override 从仓库根与 `server/` 渲染出相同仓库根 context 与 target；`bash -n scripts/ci/docker-smoke.sh` 与根级 lint/format。
- 已在本地整合认证实现后验证完整运行 smoke：`init` 自动迁移、api/web healthy、本地 `admin/admin` 登录、`/api/auth/config` 与 `/api/auth/me`、既有 SPA/资源/API 检查、失败诊断与清理通过；PR CI 会复跑该流程。
- 仍未验证：生产 Caddy TLS 签发、媒体 `forward_auth` 鉴权、目标主机完整部署、GHCR 发布与版本固定流程、多架构镜像、真实 qBittorrent/Bangumi 实网链路与浏览器端到端播放。

明确未改变：

- 生产认证、邀请码注册、密码长度/哈希规则、管理员 bootstrap 与 Session 安全 cookie 行为；
- 演示目录/封面 seed 不进入镜像或 Compose 初始化；
- 主机 `npm run dev` 默认仍是 production 模式；
- 公开多租户/开放注册未实现，属于后续独立路线。
