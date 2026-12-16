# CI 优先级路线

> 更新日期：2026-12-16
> 关联文档：[工程现状与缺口矩阵](./gaps.md)
> 标准：以可持续交付为目标的软件工程实践，而不是“本机能跑”。

## 1. 当前基线

当前 `.github/workflows/ci.yml` 在以下事件运行：

- pull request
- push 到 `main`
- merge queue
- 手动 `workflow_dispatch`

四个并行 job：

```text
Server
  npm ci --workspace=server
  npm run prisma:generate
  npm run openapi:check
  npm run typecheck
  npm test                 # 557 个单测
  npm run test:integration # 18 个 PG/Redis 集成测试
  npm run build

Web
  npm ci --workspace=web
  npm run api:check
  npm run typecheck
  npm test                 # 95 个 Vitest 测试
  npm run build

Quality
  npm ci --workspaces=false
  npm run lint             # eslint . --max-warnings=0
  npm run format:check     # prettier . --check

Docker
  docker/build-push-action@v7
    # server runtime、server tools、web 三个镜像，仅本地 tag :ci，不推送
  bash scripts/ci/docker-smoke.sh
    # 无 .env 校验 local 与 production override 的 docker compose config -q
    # 启动 postgres/redis → api/web 由 init 自动迁移（不手动跑 tools）
    # 经 web edge 校验本地 auth/config、admin/admin 登录与会话、
    # HTML/assets/SPA/404/API health/DB read
```

已具备：

- Node 22、npm 缓存、`contents: read`
- PR 上并发取消旧 run
- OpenAPI 生成物和前端生成类型的漂移检查
- controller 路由覆盖、`$ref` 解析、代表性 payload 解析
- 后端单测/集成测试、前端 Vitest 测试和前后端构建
- 根目录 ESLint + Prettier 质量门禁
- 独立 `Docker / build, compose, smoke` job（已在 PR CI 运行通过并加入 `main` required checks，绑定 GitHub Actions app 15368）：本地构建 server runtime/tools 与 web 镜像（tag `:ci`、不推送、独立 GHA cache scope），校验 local 与 production override Compose 配置，并运行本地模式 smoke（无 `.env`、`init` 自动迁移、本地 `admin/admin` 登录与能力开关、前端资源/SPA fallback、`/api/health`、`/api/anime` 读取）；失败上传诊断 artifact
- `main` 的 branch protection、required checks、squash-only 合并

关键限制：

- 前端测试覆盖数据映射、Context、播放页和主要页面，但不覆盖真实浏览器媒体、Socket.IO 和 E2E。
- Docker job 仅验证最小本地链路；完整生产部署、Caddy TLS、`forward_auth` 媒体鉴权、staging、镜像推送/发布和漏洞扫描仍未验证。
- 没有 E2E、安全扫描和发布流水线；ESLint 暂未启用类型感知规则。

## 2. P0 · 让 CI 真正成为门槛

| ID   | 内容                    | 验收标准                                                                                                                                                                                                                                         | 状态                         |
| ---- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| P0-1 | 开启 branch protection  | 要求 PR；required checks 为 `Server / contract, typecheck, test, build`、`Web / generated types, typecheck, build`、`Quality / lint, format`、`codecov/patch` 和 `Docker / build, compose, smoke`；禁止直接 push `main`；只允许 Squash and merge | Done                         |
| P0-2 | Postgres/Redis 集成测试 | CI 启动 service containers；`prisma migrate deploy` 到空库 + drift check；覆盖迁移、任务删除、转码恢复、BullMQ 取消、auth/session、library 进度、系统状态（Phase 1）；详见 [integration-tests.md](./integration-tests.md)                        | Done (Phase 1)               |
| P0-3 | 前端测试                | 引入 Vitest + Testing Library；覆盖 API 映射、`LibraryContext`、播放页状态、管理页任务/RSS 映射和主要页面；`web` 有 `npm test` 并进入 CI                                                                                                         | Done (95 tests)              |
| P0-4 | ESLint / Prettier       | 根目录统一 flat config；完整 React Hooks v7 recommended；CI 执行 `lint`（`--max-warnings=0`）和 `format:check`；失败阻断                                                                                                                         | Done                         |
| P0-5 | coverage 基线           | 前后端生成 coverage 报告并上传 artifact；记录 baseline、Vitest floor；Codecov 提供 flags/components 数据与必填 `codecov/patch`（project/component status 需 Pro 计划）                                                                           | Done (baseline + patch gate) |

### P0-1 补充

已启用：

- 要求 PR；单人项目 required approvals 为 0
- required checks：`Server / contract, typecheck, test, build`、`Web / generated types, typecheck, build`、`Quality / lint, format`、`codecov/patch`
- 分支必须基于最新 `main`
- 禁止 force push 和删除 `main`
- 管理员也不能绕过
- 仓库只允许 Squash and merge；合并后删除分支

如果以后接入 merge queue，需要同时启用 `merge_group` 并确认 required checks 在 merge group 中生效。

### P0-2 补充

已实现 Phase 1，详见 [integration-tests.md](./integration-tests.md)：

```sh
# server
npm run test:integration
```

CI 的 `server` job 现在会：

- 启动 `postgres:16-alpine` 和 `redis:7-alpine` service containers
- 对空库执行 `prisma migrate deploy`
- 执行 `prisma migrate diff --exit-code` 检查漂移
- 运行 18 个集成测试，覆盖迁移、任务删除、转码恢复、BullMQ 取消、auth/session、library 进度和系统状态

尚未覆盖：catalog/playback/API 级 E2E、RSS 同步幂等、房间/目录级联、BullMQ 重试/保留策略。这些列为后续迭代，不在 Phase 1。

### P0-4 补充

根目录统一工具链：

```sh
npm run lint          # eslint . --max-warnings=0
npm run lint:fix
npm run format        # prettier . --write --cache
npm run format:check  # prettier . --check
```

CI 新增独立的 `Quality / lint, format` job，根目录 `npm ci --workspaces=false` 后执行 lint 和 format check；该 check 已加入 branch protection。ESLint 使用完整 `eslint-plugin-react-hooks` v7 recommended，生成物、锁文件和运行时媒体目录均显式忽略。

### P0-3 补充

已完成，当前 `web` 共 12 个测试文件、95 个测试：

- `api/client.test.ts`：URL/query、JSON body、204、错误解析、非 JSON
- `data/apiCatalog.test.ts`：状态枚举、字段回退、seed 合并、占位集数、详情排序/时长/日期
- `context/LibraryContext.test.tsx`：本地/服务端模式、乐观更新、ID 解析、回滚、401、进度、已看、竞态
- `pages/WatchPage.test.tsx`：登录/加载/处理中/失败/无片源、HLS/直连、未播出、重试、401、切集竞态、进度上报、续播
- `pages/ManagePage.test.tsx`：任务状态、删除、批量操作、RSS 映射/token 脱敏/启停
- `HomePage` / `BrowsePage` / `AnimePage` / `LibraryPage` / `LoginPage` / `NotFoundPage`：页面级 smoke

仍未覆盖：`RoomPage` / `RoomsPage` 的 Socket.IO 同步、`VideoPlayer` 的 HLS/字幕/全屏/PiP、视觉回归和 a11y。这些留给 P1-7 / P2-13 / P2-15。

### P0-5 补充

已记录首版 baseline，详见 [coverage-baseline.md](./coverage-baseline.md)：

- server 单测：lines 77.11%、branches 67.32%
- server 集成：lines 13.17%、branches 4.47%（单独报告，未合并）
- web：lines 35.14%、branches 35.74%

CI 在现有 Server/Web job 内运行 coverage 并上传 `server-coverage-unit`、`server-coverage-integration`、`web-coverage` artifact。Vitest 提供本地/CI 确定性 floor；Codecov 按 flag 上传并合并 server 组件、提供 components/flags 数据与 PR patch 检查。当前 Codecov Developer 计划不包含 Project Coverage，`codecov/project` 与组件 project status 不会发布；已验证并 required 的只有 `codecov/patch`，项目/核心模块回归继续由 Vitest floor 阻断。详见 [codecov.md](./codecov.md)。

## 3. P1 · 真实链路和交付物

| ID    | 内容                          | 验收标准                                                                                                                                                                                                                                                                                                                                                              | 状态    |
| ----- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| P1-6  | Docker build + compose config | 独立 CI job 构建 server runtime/tools 与 web 镜像（tag `ci`，不推送）；local 与 production override `docker compose config -q` 通过；本地模式 Compose smoke 完成 `init` 自动迁移、本地 `admin/admin` 登录/能力开关，经 web edge 校验 HTML/assets/SPA fallback/缺失资源 4xx、`/api/health` 与 `/api/anime`；check 名称为 `Docker / build, compose, smoke`，已 required | Done    |
| P1-7  | Playwright PR smoke           | 提交 Playwright 套件；使用 mock/fixture API；覆盖登录、首页、目录、追番、播放页挂载、Review 绑定                                                                                                                                                                                                                                                                      | Planned |
| P1-8  | 安全扫描                      | `npm audit`（至少生产依赖）、Dependabot、CodeQL、SBOM；镜像扫描可后续加入                                                                                                                                                                                                                                                                                             | Planned |
| P1-9  | 运行时 OpenAPI 契约测试       | 启动真实 API 后，对关键响应按 OpenAPI schema 校验；不是只检查生成文件是否最新                                                                                                                                                                                                                                                                                         | Planned |
| P1-10 | 测试报告 artifact             | 上传 JUnit、coverage、Playwright trace/video/screenshot；失败时可直接定位                                                                                                                                                                                                                                                                                             | Planned |

### P1-6 补充

Docker CI check 已在 PR #27 的 CI 实际运行通过（冷缓存约 3m59s），并已加入 `main` branch protection（`Docker / build, compose, smoke` 绑定 GitHub Actions app 15368）：

- `.github/workflows/ci.yml` 新增并行 job `Docker / build, compose, smoke`（`runs-on: ubuntu-latest`、`timeout-minutes: 15`、`permissions: contents: read`），运行事件与现有 workflow 一致；名称固定用于 branch protection。
- 使用 Docker Buildx 本地构建三个镜像（`push: false`、`load: true`），tag 为 `ghcr.io/monsteer714/easybangumi-{server,tools,web}:ci`：`server/Dockerfile` target `runtime`（api/worker）、`server/Dockerfile` target `tools`（migrate + admin bootstrap）、`web/Dockerfile`（Caddy 静态资源与 edge proxy）。每个镜像使用独立 GHA cache scope（`server-runtime`、`server-tools`、`web`），`mode=max`。
- `scripts/ci/docker-smoke.sh` 将 `server/docker-compose.yml` 与 `server/docker-compose.prod.yml` 复制到隔离临时目录，不生成 `.env`（通过命令环境传入 `EASYBANGUMI_VERSION=ci`、`WEB_PORT`、`API_PORT`、`WEB_BIND` 或生产占位测试值）并使用唯一 Compose project name：
  - `docker compose config -q` 无 `.env` 校验 local 配置；用占位 `APP_DOMAIN=ci.example.test`、`POSTGRES_PASSWORD`、`ADMIN_PASSWORD` 校验 production override（不打印/不提交凭据）；
  - 启动 postgres/redis，再启动 api/web 由默认 `init` 服务自动执行 `prisma migrate deploy`（不手动运行 `tools`/admin bootstrap）；
  - 经 web edge 校验本地能力开关 `GET /api/auth/config`（local 且三项 disabled）、`POST /api/auth/login` 使用 `admin/admin` 返回 2xx 并设置 HttpOnly Cookie、携带 Cookie 的 `GET /api/auth/me` 返回管理员用户；
  - 经 web edge 校验：`/` 返回 2xx HTML；index 引用的 `/assets/*.js`/`*.css` 非空、2xx 且 Content-Type 正确；SPA deep route fallback 返回 index HTML；缺失 `/assets/does-not-exist.js` 返回 4xx 且不是 HTML；`/api/health` 返回 JSON `status=ok`；`/api/anime` 返回合法 JSON 对象/数组；
  - 失败时收集 `docker compose ps -a`（`docker-ps.json`）和带时间戳/无颜色的日志（`docker-compose.log`，测试凭据脱敏）到 `.docker-smoke-logs`（可由 `SMOKE_LOG_DIR` 覆盖）并上传 artifact；始终 `down -v --remove-orphans` 清理容器/卷并删除临时目录。本地可用 `WEB_PORT`（默认 18080）/`API_PORT`（默认 13000）覆盖端口。
- 本地模式 smoke 的脚本与配置校验已更新；本地整合认证实现后已通过完整运行 smoke（`init` 迁移、`admin/admin` 登录、`/api/auth/config`、SPA/资源/API 检查），PR CI 会复跑该流程。
- 边界：CI 不推送或发布镜像；不验证生产 Caddy TLS、`forward_auth` 媒体鉴权、真实 staging 或外部服务。版本 tag、镜像推送/发布和漏洞扫描留待后续。

### P1-7 分层

PR 层只跑 mock/fixture，保证快和稳定；真实栈 Playwright 放到 P2 nightly，避免外部依赖抖动阻塞合并。

## 4. P2 · 夜间与运维闭环

| ID    | 内容                            | 验收标准                                                         | 状态    |
| ----- | ------------------------------- | ---------------------------------------------------------------- | ------- |
| P2-11 | nightly：Bangumi/Mikan 外部检查 | 定时只读检查搜索、条目、公共 RSS；记录上游不可用与代码失败的区分 | Planned |
| P2-12 | qB + ffmpeg + 播放 206 canary   | 受控 RSS/种子 → 任务 → 下载 → 转码 → READY → Range 206；失败告警 | Planned |
| P2-13 | 真实栈 Playwright               | 真实 Compose：登录、播放、Review、任务控制；保留 trace           | Planned |
| P2-14 | 备份恢复演练                    | PostgreSQL dump → 空库恢复 → 启动 → 播放 smoke；记录 RPO/RTO     | Planned |
| P2-15 | bundle 预算、a11y、视觉回归     | 设置首屏/单 chunk 预算；axe smoke；关键页面截图对比              | Planned |
| P2-16 | Node 最低版本矩阵               | 按 `engines` 最低版本和当前 LTS 跑矩阵；避免只在 Node 22 验证    | Planned |

## 5. 建议执行顺序

1. **P0-1 branch protection**：先把现有 CI 变成真实门槛。
2. **P0-2 Postgres/Redis 集成测试**：覆盖最容易被 mock 掩盖的迁移和真实查询问题。
3. **P0-4 ESLint/Prettier**：已完成根目录统一工具链和 CI 质量门禁。
4. **P0-5 coverage**：记录基线，不急着提高阈值。
5. **P1-6 Docker build + P1-9 运行时契约**：验证交付物和真实响应。
6. **P1-7 Playwright smoke + P1-8 安全扫描**：建立 PR 验收层。
7. **P2 nightly**：外部 API、pipeline canary、真实 E2E、备份恢复和性能/可访问性。

## 6. 完成定义

一条 CI 能力只有在满足以下条件时才算完成：

- 有可重复的本地命令。
- 在干净 checkout 的 CI 中执行过并通过。
- 失败时能定位到具体阶段和 artifact。
- 有明确的阻断或告警策略。
- 文档记录命令、环境变量、已知限制和未验证项。

没有实际执行过的能力只能标为 Planned 或 Unverified，不能标为 Done。
