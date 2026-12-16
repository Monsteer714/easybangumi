# Docker distribution contract

> Frozen by GitHub issue #25: <https://github.com/Monsteer714/easybangumi/issues/25>
> Extended by issue #28 (local mode / one-command startup): <https://github.com/Monsteer714/easybangumi/issues/28>
> 本文记录镜像、Compose 与 Caddy 边缘契约，以及已 required 的 Docker CI 门禁；变更分发契约时同步更新本文件。本地模式细节见 [local-mode.md](./local-mode.md)。

## 1. 目标与旧实现的问题

旧 Dockerfile 把运行时、开发依赖、Prisma CLI 和 tsx 放在同一个镜像里；`server/docker-compose.yml` 依赖 `build:`、宿主机 `server/src`、`web/src/data`、演示封面目录和 `web/dist` 挂载，并用 `seed` profile 导入演示目录；Caddy 是可选 `proxy` profile，同样挂载宿主机 `web/dist`。结果本地分发无法只靠发布镜像启动，也会把仓库演示数据和开发工具带进生产初始化路径。

PR #25 冻结如下形态：同一份源码/版本产出三个镜像；本地分发是只引用镜像的独立 Compose；生产通过 overlay 强制 production 与安全 cookie；仓库开发继续用主机 `npm run dev`；不改变认证、注册或登录行为。

issue #28 在此基础上增加显式 `APP_MODE=local|production`：local 模式提供固定 `admin/admin` 本地登录并禁用注册/邀请码/改密，本地 Compose 无需 `.env` 一键启动，新增仅含 `build:` 的源码构建 override；生产认证/注册行为保持不变，公开多租户仍是后续工作。详见 [local-mode.md](./local-mode.md)。

## 2. 三个镜像

镜像统一位于 `ghcr.io/monsteer714/easybangumi-*` 命名空间。PR #25 只实现镜像与 Compose，**尚未包含 GHCR 发布/版本流水线**，仓库当前也没有已发布镜像，因此本地验证先构建临时 tag（例如 `ci`）。后续发布的 release artifact 必须为三个镜像固定同一个具体版本 tag（`EASYBANGUMI_VERSION`），不得在发布产物中使用浮动 `latest`；仓库本地/CI 的 `latest` 默认值或临时 `ci` tag 只用于开发验证。

| 镜像                 | 构建入口                         | 内容与用途                                                                                                                                                                                                                 | 不包含                                                                  |
| -------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `easybangumi-server` | `server/Dockerfile` 的 `runtime` | Node 22 alpine + openssl/tini/ffmpeg；生产依赖、生成的 Prisma Client、`dist`、`server/package.json`；API 默认 `node dist/main.js`，Worker 用同一镜像改 `node dist/worker.js`；非 root `node`，带 `/api/health` HEALTHCHECK | 开发依赖、Vitest/jsdom/TypeScript、Prisma CLI、tsx                      |
| `easybangumi-tools`  | `server/Dockerfile` 的 `tools`   | 完整依赖（含 Prisma CLI 与 tsx）、`prisma/schema.prisma`、migrations、`prisma/admin.ts`、`prisma/bootstrap-admin.ts`、最小 `src/common/env.ts`；工作目录 `/app`；无常驻默认进程；init 仅用它执行迁移                       | `web/src/data` 种子 JSON、封面、演示目录、宿主机挂载                    |
| `easybangumi-web`    | `web/Dockerfile`                 | 多阶段：Node 22 alpine 从仓库根上下文构建 `web/dist`；运行时 `caddy:2-alpine`，内置 `/srv/web`、`/srv/media` 与 `/etc/caddy/Caddyfile`，非 root UID 1001，暴露 80/443                                                      | 宿主机 `web/dist`、Caddyfile 挂载、构建期依赖留在运行镜像之外的开发工具 |

### Admin bootstrap 拆分

- `server/prisma/admin.ts` 持有 `ensureAdmin`、共享的用户名/密码 schema、Argon2id 参数，以及创建/更新管理员、补齐 ADMIN 角色、刷新密码时撤销会话的幂等逻辑。
- `server/prisma/bootstrap-admin.ts` 在主机上安静加载 `server/.env`，复用同一 `env` 校验后调用 `ensureAdmin`，输出简洁结果并断开 Prisma；失败以非零状态退出。它不处理目录、封面或演示用户。
- `server/prisma/seed.ts` 继续通过同一 helper 创建管理员，并保留仓库开发用的 demo member、demo catalog 与封面复制（`npm run prisma:seed`）；该演示 seed 不进入任何容器镜像或 Compose 初始化。
- 主机命令为 `npm run prisma:bootstrap-admin`；生产容器 `tools` 命令为 `sh -c "npx prisma migrate deploy && npx tsx prisma/bootstrap-admin.ts"`。本地模式不需要 `tools`：`init` 只执行 `npx prisma migrate deploy`，API 在 local 模式启动时 ensure 真实 `admin` 用户（Argon2 哈希，固定 `admin/admin`）。生产 overlay 下 `init` 为 no-op，不会自动迁移。

## 3. Web 边缘契约

`web/Caddyfile` 烘焙进 web 镜像，是唯一的公开入口：

- `/api/*` 与 `/socket.io/*` 反向代理到 `api:3000`。
- `/media/*` 从 `/srv/media` 媒体卷直接提供；封面长缓存 immutable，其余播放资源短缓存并需重新验证。该路径绕过 API 的媒体会话检查，只适用于可信私有网络；`forward_auth` 媒体鉴权与 TLS 尚未在本仓库验证。
- `/assets/*` 只做静态文件服务：不存在的资源返回 **404**，不会回退成 `index.html`，避免过期页面把缺资源误判为 200 HTML。
- 其余非 API/非媒体路由保留 SPA fallback 到 `/index.html`，深层 React Router 路由可直接刷新。
- `APP_DOMAIN` 默认本地 `:80` 纯 HTTP；生产 overlay 强制要求真实域名以启用 Caddy 自动 TLS。

## 4. Compose 契约

### 本地分发（`server/docker-compose.yml`）

- 只引用 `ghcr.io/monsteer714/easybangumi-{server,tools,web}:${EASYBANGUMI_VERSION:-latest}`，没有 `build:`、宿主机源码/`web/dist`/Caddyfile 挂载，也没有演示目录或封面挂载。`server/docker-compose.build.yml` 是单独的源码 checkout 构建 override，不改变基础分发文件的 image-only 契约。
- 首次 `docker compose up -d` 不需要任何 `.env`：`env_file` 使用可选 `.env`（`required: false`，Compose v2.24+；本仓库用 Compose 5.8.1 验证），`environment` 显式覆盖 `APP_MODE=local`、`NODE_ENV=development`、`COOKIE_SECURE=false`。数据库默认仅用于内部 Docker 网络（`easybangumi` / `easybangumi-local-only`，PostgreSQL/Redis/qBittorrent 不发布宿主端口）；不得在公网或生产使用这些默认值。
- 默认服务为 postgres、redis、qbittorrent、init、api、worker、web；`web` 默认启动，宿主端口默认只绑定回环：`${WEB_BIND:-127.0.0.1}:${WEB_PORT:-8080}:80`；api 默认 `127.0.0.1:${API_PORT:-3000}:3000`。
- 默认一次性 `init` 服务使用 tools 镜像、无 profile，命令仅为 `npx prisma migrate deploy`（不创建管理员）；`api` 与 `worker` 通过 `depends_on` 等待 `init` 的 `service_completed_successfully` 且 PostgreSQL/Redis 健康，`web` 等 API healthy。重复启动会幂等执行迁移。
- `tools` 仅在 `--profile tools` 下作为一次性命令运行，完成迁移与管理员 bootstrap，`restart: 'no'`，不需要宿主机挂载；本地默认流程不再调用它。
- 本地模式行为、固定 `admin/admin` 警告与 `${VAR:?}` 生产约束详见 [local-mode.md](./local-mode.md)。
- 命名卷：`pg_data`、`redis_data`、`media`、`downloads`、`qbittorrent_config`、`caddy_data`、`caddy_config`。
- 首次部署目录为空；目录与封面通过应用自己的导入流程进入数据库/媒体卷。本地开发 seed 不随容器初始化。
- 不提供开发用 Compose；主机开发直接使用 `npm run dev`，默认仍为 `production` 模式（普通邀请/管理员语义），除非显式设置 `APP_MODE=local`。

### 源码构建 override（`server/docker-compose.build.yml`）

- 只添加 `build:`，不改变服务拓扑、默认镜像 tag 或环境；基础 `docker-compose.yml` 仍保持 image-only。
- Compose 以第一个文件所在目录 `server/` 作为项目根，因此 override 中 `context: ..` 指向仓库根；从仓库根或 `server/` 内调用解析结果一致。api/worker 使用 `server/Dockerfile` 的 `runtime` target，init/tools 使用 `tools` target，web 使用 `web/Dockerfile`。
- 仓库根命令：`docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build`；`server/` 内等价命令：`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`。

### 生产 overlay（`server/docker-compose.prod.yml`）

与基础文件叠加使用：`docker compose -f server/docker-compose.yml -f server/docker-compose.prod.yml ...`。

- 强制覆盖 api / worker / init / tools 为 `APP_MODE=production`、`NODE_ENV=production` 与 `COOKIE_SECURE=true`；缺少安全 cookie 时 API 会拒绝启动。
- 通过 Compose `${VAR:?}` 要求显式 `POSTGRES_PASSWORD`、`APP_DOMAIN`（真实 HTTPS 主机名）与 `ADMIN_PASSWORD`（8–128 位强密码，由 admin bootstrap 校验）；不提供本地弱默认凭据，生产配置校验在上述变量缺失时失败。
- `init` 在 overlay 中覆盖为立即退出 0 的 no-op（只打印提示），保持 api/worker 的 `service_completed_successfully` 依赖有效但不自动运行生产迁移；生产迁移与管理员 bootstrap 仍必须显式运行 `--profile tools run --rm tools`。
- web 用 Compose `!override` 将端口替换为 `80:80`、`443:443`、`443:443/udp`。
- 真实域名 TLS 签发属于目标环境/staging 验收，不在配置校验中验证；`forward_auth` 与目标主机部署同样未验证。

## 5. 本地命令

在仓库根目录构建三个临时镜像（CI 与本地验证使用）：

```sh
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .
```

本地分发（无需 `.env`，无需管理员配置）从 `server/` 启动：

```sh
cd server
EASYBANGUMI_VERSION=ci docker compose up -d
```

入口为 `http://127.0.0.1:8080`（默认仅回环），固定本地账号 `admin` / `admin`。

源码 checkout 本地构建启动：

```sh
# 仓库根目录
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build
# 或 cd server 后
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

生产先在 `server/.env`（或环境变量）显式配置真实 `APP_DOMAIN`、强 `POSTGRES_PASSWORD` 与 8–128 位 `ADMIN_PASSWORD`，不要在本地模式公网暴露，也不要把 `.env` 提交进仓库：

```sh
cd server
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## 6. 验证与未验证边界

已在本地/CI 历史中验证：三个镜像构建；旧的本地与生产 Compose 配置校验（生产使用临时占位 `APP_DOMAIN` 与测试值）；旧最小本地 Compose smoke（`tools` 迁移 + 管理员 bootstrap、web 首页 HTML、首页引用的 JS/CSS、SPA 深层路由、缺失 `/assets/*` 返回 4xx、`/api/health` 与真实数据库读取 `/api/anime`）。

本次 local mode 契约已验证：`docker compose -f docker-compose.yml config -q` 在无 `.env` 临时目录通过；生产 overlay 在占位 `APP_DOMAIN`/`POSTGRES_PASSWORD`/`ADMIN_PASSWORD` 下通过并渲染出 `APP_MODE=production`/`NODE_ENV=production`/`COOKIE_SECURE=true`、80/443 端口与 `init` no-op；`APP_MODE=local`/`NODE_ENV=development`/`COOKIE_SECURE=false`、回环端口与默认 `init` 命令已核对；`docker-compose.build.yml` 从仓库根与 `server/` 渲染的 build 路径一致指向仓库根；`bash -n scripts/ci/docker-smoke.sh`、根级 lint/format 通过。CI job `Docker / build, compose, smoke` 的名称和镜像构建流程保持不变。

已在本地整合认证实现并验证完整运行 smoke：本地 `init` 自动迁移、api/web healthy、`/api/auth/config` 本地标志、经 web edge 的 `admin/admin` 登录与 `/api/auth/me`、既有 SPA/asset/API 检查、失败诊断与清理；PR CI 会复跑该流程。

尚未验证：

- GHCR 镜像发布、release 版本固定流程、多架构构建；
- 生产域名 TLS 签发、`forward_auth` 媒体鉴权、目标主机完整部署；
- 真实 qBittorrent/Bangumi/ffmpeg 实网链路与浏览器播放 E2E；
- 公开多租户/开放注册（属于后续独立路线，当前未实现）。
