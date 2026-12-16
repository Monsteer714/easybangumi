# Docker distribution contract

> Frozen by GitHub issue #25: <https://github.com/Monsteer714/easybangumi/issues/25>
> 本文记录镜像、Compose 与 Caddy 边缘契约，以及已 required 的 Docker CI 门禁；变更分发契约时同步更新本文件。

## 1. 目标与旧实现的问题

旧 Dockerfile 把运行时、开发依赖、Prisma CLI 和 tsx 放在同一个镜像里；`server/docker-compose.yml` 依赖 `build:`、宿主机 `server/src`、`web/src/data`、演示封面目录和 `web/dist` 挂载，并用 `seed` profile 导入演示目录；Caddy 是可选 `proxy` profile，同样挂载宿主机 `web/dist`。结果本地分发无法只靠发布镜像启动，也会把仓库演示数据和开发工具带进生产初始化路径。

PR 1 冻结如下形态：同一份源码/版本产出三个镜像；本地分发是只引用镜像的独立 Compose；生产通过 overlay 强制 production 与安全 cookie；仓库开发继续用主机 `npm run dev`；不改变认证、注册或登录行为。

## 2. 三个镜像

镜像统一位于 `ghcr.io/monsteer714/easybangumi-*` 命名空间。PR 1 只实现镜像与 Compose，**尚未包含 GHCR 发布/版本流水线**，仓库当前也没有已发布镜像，因此本地验证先构建临时 tag（例如 `ci`）。后续发布的 release artifact 必须为三个镜像固定同一个具体版本 tag（`EASYBANGUMI_VERSION`），不得在发布产物中使用浮动 `latest`；仓库本地/CI 的 `latest` 默认值或临时 `ci` tag 只用于开发验证。

| 镜像                 | 构建入口                         | 内容与用途                                                                                                                                                                                                                 | 不包含                                                                  |
| -------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `easybangumi-server` | `server/Dockerfile` 的 `runtime` | Node 22 alpine + openssl/tini/ffmpeg；生产依赖、生成的 Prisma Client、`dist`、`server/package.json`；API 默认 `node dist/main.js`，Worker 用同一镜像改 `node dist/worker.js`；非 root `node`，带 `/api/health` HEALTHCHECK | 开发依赖、Vitest/jsdom/TypeScript、Prisma CLI、tsx                      |
| `easybangumi-tools`  | `server/Dockerfile` 的 `tools`   | 完整依赖（含 Prisma CLI 与 tsx）、`prisma/schema.prisma`、migrations、`prisma/admin.ts`、`prisma/bootstrap-admin.ts`、最小 `src/common/env.ts`；工作目录 `/app`；无常驻默认进程                                            | `web/src/data` 种子 JSON、封面、演示目录、宿主机挂载                    |
| `easybangumi-web`    | `web/Dockerfile`                 | 多阶段：Node 22 alpine 从仓库根上下文构建 `web/dist`；运行时 `caddy:2-alpine`，内置 `/srv/web`、`/srv/media` 与 `/etc/caddy/Caddyfile`，非 root UID 1001，暴露 80/443                                                      | 宿主机 `web/dist`、Caddyfile 挂载、构建期依赖留在运行镜像之外的开发工具 |

### Admin bootstrap 拆分

- `server/prisma/admin.ts` 持有 `ensureAdmin`、共享的用户名/密码 schema、Argon2id 参数，以及创建/更新管理员、补齐 ADMIN 角色、刷新密码时撤销会话的幂等逻辑。
- `server/prisma/bootstrap-admin.ts` 在主机上安静加载 `server/.env`，复用同一 `env` 校验后调用 `ensureAdmin`，输出简洁结果并断开 Prisma；失败以非零状态退出。它不处理目录、封面或演示用户。
- `server/prisma/seed.ts` 继续通过同一 helper 创建管理员，并保留仓库开发用的 demo member、demo catalog 与封面复制（`npm run prisma:seed`）；该演示 seed 不进入任何容器镜像或 Compose 初始化。
- 主机命令为 `npm run prisma:bootstrap-admin`；容器 `tools` 命令为 `sh -c "npx prisma migrate deploy && npx tsx prisma/bootstrap-admin.ts"`。

## 3. Web 边缘契约

`web/Caddyfile` 烘焙进 web 镜像，是唯一的公开入口：

- `/api/*` 与 `/socket.io/*` 反向代理到 `api:3000`。
- `/media/*` 从 `/srv/media` 媒体卷直接提供；封面长缓存 immutable，其余播放资源短缓存并需重新验证。该路径绕过 API 的媒体会话检查，只适用于可信私有网络；`forward_auth` 媒体鉴权与 TLS 尚未在本仓库验证。
- `/assets/*` 只做静态文件服务：不存在的资源返回 **404**，不会回退成 `index.html`，避免过期页面把缺资源误判为 200 HTML。
- 其余非 API/非媒体路由保留 SPA fallback 到 `/index.html`，深层 React Router 路由可直接刷新。
- `APP_DOMAIN` 默认本地 `:80` 纯 HTTP；生产 overlay 强制要求真实域名以启用 Caddy 自动 TLS。

## 4. Compose 契约

### 本地分发（`server/docker-compose.yml`）

- 只引用 `ghcr.io/monsteer714/easybangumi-{server,tools,web}:${EASYBANGUMI_VERSION:-latest}`，没有 `build:`、宿主机源码/`web/dist`/Caddyfile 挂载，也没有演示目录或封面挂载。
- 默认服务为 postgres、redis、qbittorrent、api、worker、web；`web` 默认启动，宿主端口默认只绑定回环：`${WEB_BIND:-127.0.0.1}:${WEB_PORT:-8080}:80`；api 默认 `127.0.0.1:${API_PORT:-3000}:3000`。PostgreSQL、Redis、qBittorrent 不发布宿主端口。
- 本地仅由 Compose 设置 `NODE_ENV=development` 与 `COOKIE_SECURE=false`；`env_file: .env` 提供数据库口令、管理员凭据等，Compose 内覆盖 `DATABASE_URL`、`REDIS_URL`、`MEDIA_ROOT=/srv/media`、`DOWNLOAD_ROOT=/downloads` 与 `QBITTORRENT_URL`。
- `tools` 仅在 `--profile tools` 下作为一次性命令运行，完成迁移与管理员 bootstrap，`restart: 'no'`，不需要宿主机挂载。
- 命名卷：`pg_data`、`redis_data`、`media`、`downloads`、`qbittorrent_config`、`caddy_data`、`caddy_config`。
- 首次部署目录为空；目录与封面通过应用自己的导入流程进入数据库/媒体卷。本地开发 seed 不随容器初始化。
- 不提供开发用 Compose；主机开发直接使用 `npm run dev`。
- Local `APP_MODE=local` 认证模式已实现（固定 `admin/admin`、启用正常 Session、关闭注册/邀请/改密接口、前端隐藏注册入口，详见 [local-mode.md](./local-mode.md)）；local Compose 的默认模式切换与一键初始化由后续本地启动 PR 接入，不能影响 production 配置。

### 生产 overlay（`server/docker-compose.prod.yml`）

与基础文件叠加使用：`docker compose -f server/docker-compose.yml -f server/docker-compose.prod.yml ...`。

- api / worker / tools 覆盖 `NODE_ENV=production` 与 `COOKIE_SECURE=true`；缺少安全 cookie 时 API 会拒绝启动。
- web 要求显式 `APP_DOMAIN`（`${APP_DOMAIN:?Set APP_DOMAIN to your HTTPS hostname}`），并用 Compose `!override` 将端口替换为 `80:80`、`443:443`、`443:443/udp`。
- 不提供本地弱默认凭据；`.env` 必须显式提供数据库口令、管理员用户名/密码等。真实域名 TLS 签发属于目标环境/staging 验收，不在配置校验中验证。

## 5. 本地命令

在仓库根目录构建三个临时镜像（CI 与本地验证使用）：

```sh
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .
```

准备 `server/.env`（至少 `POSTGRES_PASSWORD`、`ADMIN_USERNAME`、`ADMIN_PASSWORD`，不要提交），然后从 `server/` 启动：

```sh
cd server
EASYBANGUMI_VERSION=ci docker compose --profile tools run --rm tools
EASYBANGUMI_VERSION=ci docker compose up -d
```

本地入口为 `http://127.0.0.1:8080`（默认仅回环）。生产先在 `server/.env` 配置真实 `APP_DOMAIN` 与强凭据，再运行：

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## 6. 验证与未验证边界

本地已验证：三个镜像构建；本地与生产 Compose 配置校验（生产使用临时占位 `APP_DOMAIN` 与测试值）；最小本地 Compose smoke（空库迁移 + 管理员 bootstrap、web 首页 HTML、首页引用的 JS/CSS、SPA 深层路由、缺失 `/assets/*` 返回 4xx、`/api/health` 与真实数据库读取 `/api/anime`）。

CI 门禁验证：独立 job `Docker / build, compose, smoke` 在 PR CI 通过（冷缓存约 3m59s），执行三镜像构建、local/production Compose 配置校验和上述最小 smoke，失败上传诊断 artifact；该 check 已加入 `main` branch protection 并绑定 GitHub Actions app 15368。更丰富的 server API/浏览器 E2E 留在后续独立 CI。

尚未验证或不在本轮范围：

- GHCR 镜像发布、release 版本固定流程、多架构构建；
- 生产域名 TLS 签发、`forward_auth` 媒体鉴权、目标主机完整部署；
- 真实 qBittorrent/Bangumi/ffmpeg 实网链路与浏览器播放 E2E；
- local Compose 默认切换 `APP_MODE=local` 与一键初始化（启动体验后续 PR；认证模式本身已实现）。
