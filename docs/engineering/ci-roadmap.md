# CI 优先级路线

> 更新日期：2026-12-11
> 关联文档：[工程现状与缺口矩阵](./gaps.md)
> 标准：以可持续交付为目标的软件工程实践，而不是“本机能跑”。

## 1. 当前基线

当前 `.github/workflows/ci.yml` 在以下事件运行：

- pull request
- push 到 `main`
- merge queue
- 手动 `workflow_dispatch`

两个并行 job：

```text
Server
  npm ci
  npm run prisma:generate
  npm run openapi:check
  npm run typecheck
  npm test                 # 32 个 spec 文件，483 个测试
  npm run build

Web
  npm ci
  npm run api:check
  npm run typecheck
  npm run build
```

已具备：

- Node 22、npm 缓存、`contents: read`
- PR 上并发取消旧 run
- OpenAPI 生成物和前端生成类型的漂移检查
- controller 路由覆盖、`$ref` 解析、代表性 payload 解析
- 后端单测和前后端构建
- `main` 的 branch protection、required checks、squash-only 合并

关键限制：

- 测试以 mock Prisma/Redis/网络为主，没有真实数据库和队列。
- 没有前端测试、lint、coverage、E2E、Docker、安全扫描和发布流水线。

## 2. P0 · 让 CI 真正成为门槛

| ID | 内容 | 验收标准 | 状态 |
| --- | --- | --- | --- |
| P0-1 | 开启 branch protection | 要求 PR；required checks 为 `Server / contract, typecheck, test, build` 和 `Web / generated types, typecheck, build`；禁止直接 push `main`；只允许 Squash and merge | Done |
| P0-2 | Postgres/Redis 集成测试 | CI 启动 service containers；`prisma migrate deploy` 到空库 + drift check；覆盖迁移、任务删除、转码恢复、BullMQ 取消、auth/session、library 进度、系统状态（Phase 1）；详见 [integration-tests.md](./integration-tests.md) | Done (Phase 1) |
| P0-3 | 前端测试 | 引入 Vitest + Testing Library；覆盖 API 映射、`LibraryContext`、播放页状态、管理页任务映射；`web` 有 `npm test` 并进入 CI | Planned |
| P0-4 | ESLint / Prettier | 前后端有 lint/format 配置；CI 执行 `lint` 和 `format:check`；失败阻断 | Planned |
| P0-5 | coverage 基线 | 前后端生成 coverage 报告并上传 artifact；先记录基线，再对核心模块逐步设阈值 | Planned |

### P0-1 补充

已启用：

- 要求 PR；单人项目 required approvals 为 0
- required checks：`Server / contract, typecheck, test, build`、`Web / generated types, typecheck, build`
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
- 运行 15 个集成测试，覆盖迁移、任务删除、转码恢复、BullMQ 取消、auth/session、library 进度和系统状态

尚未覆盖：catalog/playback/API 级 E2E、RSS 同步幂等、房间/目录级联、BullMQ 重试/保留策略。这些列为后续迭代，不在 Phase 1。

### P0-3 补充

优先覆盖“API 数据到页面视图”的映射，而不是一开始追求组件覆盖率：

- `mapCatalogItems` / `mapAnimeDetail`
- `LibraryContext` 的合并、乐观更新、回滚
- `WatchPage` 的 playback 状态机
- `ManagePage` 的任务/RSS 映射与状态文案

## 3. P1 · 真实链路和交付物

| ID | 内容 | 验收标准 | 状态 |
| --- | --- | --- | --- |
| P1-6 | Docker build + compose config | CI 构建 server 镜像；`docker compose config` 通过；镜像可启动并返回 health | Planned |
| P1-7 | Playwright PR smoke | 提交 Playwright 套件；使用 mock/fixture API；覆盖登录、首页、目录、追番、播放页挂载、Review 绑定 | Planned |
| P1-8 | 安全扫描 | `npm audit`（至少生产依赖）、Dependabot、CodeQL、SBOM；镜像扫描可后续加入 | Planned |
| P1-9 | 运行时 OpenAPI 契约测试 | 启动真实 API 后，对关键响应按 OpenAPI schema 校验；不是只检查生成文件是否最新 | Planned |
| P1-10 | 测试报告 artifact | 上传 JUnit、coverage、Playwright trace/video/screenshot；失败时可直接定位 | Planned |

### P1-7 分层

PR 层只跑 mock/fixture，保证快和稳定；真实栈 Playwright 放到 P2 nightly，避免外部依赖抖动阻塞合并。

## 4. P2 · 夜间与运维闭环

| ID | 内容 | 验收标准 | 状态 |
| --- | --- | --- | --- |
| P2-11 | nightly：Bangumi/Mikan 外部检查 | 定时只读检查搜索、条目、公共 RSS；记录上游不可用与代码失败的区分 | Planned |
| P2-12 | qB + ffmpeg + 播放 206 canary | 受控 RSS/种子 → 任务 → 下载 → 转码 → READY → Range 206；失败告警 | Planned |
| P2-13 | 真实栈 Playwright | 真实 Compose：登录、播放、Review、任务控制；保留 trace | Planned |
| P2-14 | 备份恢复演练 | PostgreSQL dump → 空库恢复 → 启动 → 播放 smoke；记录 RPO/RTO | Planned |
| P2-15 | bundle 预算、a11y、视觉回归 | 设置首屏/单 chunk 预算；axe smoke；关键页面截图对比 | Planned |
| P2-16 | Node 最低版本矩阵 | 按 `engines` 最低版本和当前 LTS 跑矩阵；避免只在 Node 22 验证 | Planned |

## 5. 建议执行顺序

1. **P0-1 branch protection**：先把现有 CI 变成真实门槛。
2. **P0-2 Postgres/Redis 集成测试**：覆盖最容易被 mock 掩盖的迁移和真实查询问题。
3. **P0-4 ESLint/Prettier + P0-3 前端测试**：补齐静态质量和前端回归。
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
