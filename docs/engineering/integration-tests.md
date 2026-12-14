# PostgreSQL and Redis integration tests

> Frozen by GitHub issue #7: https://github.com/Monsteer714/easybangumi/issues/7
> This document is the implementation contract. Change the issue and this file together.

# 背景

server 当前有 33 个 spec 文件、532 个测试，全部是单元测试：Prisma 用 fake，Jobs/Redis 用 mock，qBittorrent、ffmpeg、Bangumi、RSS HTTP 也都是 fake。CI 的 `server` job 只执行：

```text
npm ci → prisma generate → openapi:check → typecheck → npm test → build
```

没有 PostgreSQL/Redis service，也没有真实数据库/队列测试。结果是以下行为没有被自动验证：

- migration SQL 能否在空库上完整执行
- 唯一约束、外键、级联、枚举是否真实生效
- Prisma 事务和并发 `updateMany` 是否符合预期
- BullMQ 固定 job id、取消标记、TTL、跨连接可见性是否真实工作
- API 和 Worker 作为两个进程共享 PG/Redis 时的行为

本 issue 冻结集成测试的范围、harness、CI 形态和验收标准。实现按本 issue 执行。

# 目标

1. 在 CI 的 `server` job 中启动 PostgreSQL 16 和 Redis 7 service containers。
2. 对空库执行 `prisma migrate deploy`，并检查迁移结果与 `schema.prisma` 无漂移。
3. 新增独立入口 `npm run test:integration`，不把真实依赖混进现有 `npm test`。
4. 覆盖 PG 的迁移、约束、事务/并发，以及 Redis 的 BullMQ、取消标记、TTL、跨连接语义。
5. 保持现有 532 个单元测试不变、仍可在无 PG/Redis 环境运行。
6. 外部依赖继续 fake：不启动 qBittorrent、不运行 ffmpeg、不访问 Bangumi/RSS 网络。

# 非目标

- 不把所有单元测试改成真实数据库测试。
- 不覆盖每个 Prisma model 的 CRUD。
- 不做 Playwright/E2E、Docker build、coverage、lint、nightly。
- 不验证 qBittorrent、ffmpeg、Bangumi、RSS 网络集成。
- 不实现多 Worker/多实例锁；当前转码锁仍是进程内锁。
- 不改变现有 API、数据库 schema 或业务行为；本 issue 只增加测试与 CI 能力。

# 测试原则

- 集成测试只覆盖 **mock 挡不住的边界**：迁移、约束、事务、并发、真实队列语义。
- 每个测试只验证一个风险；断言真实持久化结果，不只看 service 返回值。
- 使用真实 PG/Redis，外部服务 fake。
- API 和 Worker 是两个进程：Redis 测试必须至少用两个连接验证跨进程可见性。
- 测试必须可重复、隔离、确定；不用固定 `sleep`，用轮询等待。
- 测试库必须是独立 `*_test` 数据库；Redis 必须使用独立 DB index，禁止指向开发/生产。
- 现有单元测试继续保留；集成测试是补充，不是替代。

# CI 形态

为保持 branch protection 的 required check 名称不变，集成测试运行在现有 `server` job 内，而不是新增未受保护的 job：

```mermaid
sequenceDiagram
    autonumber
    participant Dev as 开发者
    participant Git as GitHub
    participant Runner as server runner<br/>(ubuntu-latest)
    participant PG as postgres:16-alpine<br/>service container
    participant Redis as redis:7-alpine<br/>service container
    participant Tests as Vitest integration

    Dev->>Git: push / PR
    Git->>Runner: 启动 server job
    Runner->>PG: 启动容器 + health check
    Runner->>Redis: 启动容器 + health check
    Runner->>Runner: npm ci / prisma generate
    Runner->>Runner: openapi:check / typecheck / npm test
    Runner->>PG: npm run prisma:deploy
    Runner->>PG: prisma migrate diff --exit-code
    Runner->>Tests: npm run test:integration
    Tests->>PG: 真实 SQL / 事务 / 并发
    Tests->>Redis: 真实 BullMQ / 取消标记 / TTL
    Tests-->>Runner: pass / fail
    Runner->>Runner: npm run build
```

CI 约定：

- `services.postgres`：`postgres:16-alpine`，健康检查 `pg_isready`
- `services.redis`：`redis:7-alpine`，健康检查 `redis-cli ping`
- 端口映射到 runner host；steps 直接跑在 runner 上，使用 `localhost:5432` / `localhost:6379`
- `DATABASE_URL` 指向 `easybangumi_test`
- `TEST_REDIS_URL` 指向 `/1` 或独立实例
- `NODE_ENV=test`
- 迁移后执行漂移检查：

```sh
npx prisma migrate diff \
  --from-url "$DATABASE_URL" \
  --to-schema-datamodel prisma/schema.prisma \
  --exit-code
```

返回 0 表示一致；返回 2 表示数据库与 schema 有差异，CI 失败。

# Harness 契约

新增文件：

```text
server/vitest.integration.config.mts
server/test/integration/setup.ts
server/test/integration/helpers.ts
server/test/integration/*.spec.ts
```

脚本：

```json
{
  "test": "vitest run",
  "test:integration": "vitest run --config vitest.integration.config.mts"
}
```

规则：

- `vitest.config.mts` 排除 `test/integration/**`，`npm test` 仍只跑单元测试。
- `vitest.integration.config.mts` 只包含 `test/integration/**/*.spec.ts`。
- 集成测试串行执行（`fileParallelism: false` 或单 worker），避免共享 PG/Redis 互相污染。
- `setup.ts` 在测试模块导入前设置 `DATABASE_URL`、`REDIS_URL`、`NODE_ENV`。
- 数据库名必须以 `_test` 结尾，否则拒绝运行。
- Redis 必须使用非 0 DB 或显式 `TEST_REDIS_URL`，否则拒绝运行，避免 `FLUSHDB` 清掉开发数据。
- 本地可通过 `server/.env.test` 提供 `TEST_DATABASE_URL`、`TEST_REDIS_URL`；该文件不提交。
- 每个测试前：
  - `TRUNCATE` 所有业务表（保留 `_prisma_migrations`）并 `RESTART IDENTITY CASCADE`
  - `FLUSHDB` 测试 Redis
- 测试结束关闭 Prisma、Queue、Worker、QueueEvents、Redis 连接。
- 异步等待使用 `waitFor` 轮询（默认 5 秒超时），不使用固定 sleep。
- 使用 factory 创建最小数据，不依赖完整 seed。

# 覆盖矩阵

## P0 · 必须实现

| #     | 链路                   | 真实依赖   | 关键断言                                                                                                 |
| ----- | ---------------------- | ---------- | -------------------------------------------------------------------------------------------------------- |
| P0-1  | 空库迁移               | PG         | `migrate deploy` 成功；`_prisma_migrations` 无失败/回滚记录；关键表可读写                                |
| P0-2  | schema 漂移            | PG         | `migrate diff --exit-code` 返回 0                                                                        |
| P0-3  | 并发创建相同 infohash  | PG + Redis | 两个 `createMagnet` 并发只产生一行；返回同一任务；固定 job id 只产生一个 job                             |
| P0-4  | 删除任务成功           | PG + Redis | 任务删除；关联 `RssItem` 变 `IGNORED` 且 `taskId=null`；waiting acquire/transcode job 移除；取消标记存在 |
| P0-5  | 删除任务 qB 失败       | PG + Redis | 任务保留；RSS 不变；取消标记被清除                                                                       |
| P0-6  | 僵尸转码回收           | PG         | `updatedAt` 超过 6 小时的 `TRANSCODING` 变 `QUEUED`；新鲜任务不变；QUEUED 重新入队 acquire               |
| P0-7  | 陈旧转码 delivery      | PG         | 任务为 `QUEUED/READY` 时，旧 `processTranscode` 不调用转码、不写状态                                     |
| P0-8  | 并发写回转码状态       | PG         | 旧转码完成前任务已被新尝试写成 `READY`，旧 `updateMany` 不覆盖                                           |
| P0-9  | BullMQ 固定 job id     | Redis      | 同一 taskId 连续入队两次只有一个 job；job data 正确                                                      |
| P0-10 | 取消 waiting job + TTL | Redis      | `cancelTask` 设置标记、移除 waiting job；TTL 在 10 分钟内；`clearTaskCancellation` 可清除                |
| P0-11 | 跨连接可见性           | Redis      | 连接 A 写取消标记，连接 B 能读到，模拟 API/Worker 两进程                                                 |

## P1 · 本 issue 一并实现

| #    | 链路                | 真实依赖     | 关键断言                                                               |
| ---- | ------------------- | ------------ | ---------------------------------------------------------------------- |
| P1-1 | active job 不被移除 | Redis/BullMQ | active job 仍在；标记存在；Worker 释放后正常完成                       |
| P1-2 | 邀请码并发注册      | PG           | 同一邀请码并发注册只成功一个；只创建一个用户；邀请只消费一次           |
| P1-3 | Session 过期        | PG           | 过期 session 被拒绝并删除；有效 session 继续可用                       |
| P1-4 | 观看进度并发/旧写入 | PG           | 同一 `(userId, episodeId)` 只有一行；旧 `clientUpdatedAt` 不覆盖新进度 |
| P1-5 | 系统状态 + 心跳     | PG + Redis   | `database.ok` / `redis.ok`；心跳可读；过期/缺失时 Worker 离线          |

## P2 · 后续迭代，不在本 issue

- 放映室成员/消息级联
- 目录导入/别名 upsert
- RSS 同步幂等（PG + Redis + 本地 XML fixture）
- BullMQ 重试次数/退避/保留策略
- API 级 E2E（登录、任务列表、删除）
- 多 Worker/多实例锁

# 实现顺序

1. 新增 harness、配置、脚本，确保现有 `npm test` 不受影响。
2. 实现 P0-1～P0-8（PG）。
3. 实现 P0-9～P0-11（Redis）。
4. 实现 P1-1～P1-5。
5. 修改 `.github/workflows/ci.yml`：service containers、迁移、漂移检查、集成测试。
6. 更新 `docs/engineering/integration-tests.md`、`docs/engineering/ci-roadmap.md`、`docs/ARCHITECTURE.md`。
7. 本地验证 + CI 验证。

# 验收标准

- [ ] 本 issue 和 `docs/engineering/integration-tests.md` 冻结并一致。
- [ ] CI `server` job 启动 PG 16 + Redis 7，health check 通过。
- [ ] 空库 `prisma migrate deploy` 成功。
- [ ] `prisma migrate diff --exit-code` 通过。
- [ ] `npm run test:integration` 覆盖上述 P0/P1 链路并通过。
- [ ] 现有 `npm test` 532 个单元测试不变，仍可在无 PG/Redis 环境通过。
- [ ] `npm run typecheck`、`npm run build`、`openapi:check` 通过。
- [ ] 文档记录命令、环境变量、隔离策略、已知限制。
- [ ] 本地真实 PG/Redis 执行过，并记录结果。
- [ ] PR 通过 required checks 后 squash merge。

# 边界与限制

- 集成测试使用空库 + migrations，不复制现有数据库或生产数据。
- 测试数据由 factory 创建，不使用 seed/生产数据。
- 外部 qBittorrent/ffmpeg/Bangumi/RSS 仍 fake。
- 当前转码锁是进程内锁；多 Worker 场景仍可能重复转码，本 issue 不解决。
- Redis 测试使用独立 DB，不验证 Redis 故障注入。
- CI service containers 是临时容器，job 结束即销毁。
- 该 issue 只覆盖 Phase 1；P2 路径仍是后续工作。

# 参考

- `docs/engineering/ci-roadmap.md` P0-2
- `docs/architecture/download-lifecycle.md`
- Prisma migrations: `server/prisma/migrations/`
- GitHub Actions service containers
