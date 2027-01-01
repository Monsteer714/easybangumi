# Batch task actions

> Frozen by GitHub issue #9: https://github.com/Monsteer714/easybangumi/issues/9
> This document is the implementation contract. Change the issue and this file together.

# 背景

`/manage` 任务队列目前只有单任务操作：暂停、继续、开始、重试、删除。任务多时清理死种、批量暂停、批量重试都很繁琐。

本 issue 冻结批量任务操作的 5 个 action、API 契约、服务端执行语义、前端选择规则、时序图和测试矩阵。实现按本 issue 执行。

# 目标

1. `/manage` 增加显式“批量选择”模式。
2. 支持批量 `pause`、`resume`、`start`、`retry`、`delete`。
3. 新增 `POST /api/admin/tasks/batch`，一次处理最多 100 个任务。
4. 返回 HTTP 200 + 逐项结果，允许部分成功。
5. 服务端按请求内并发 3 处理 item，避免打爆 qB/Redis/PG。
6. 删除任务时每个 item 的 RSS + DownloadTask 写入同一个 PG 事务。
7. 只有删除弹确认；其他 action 不弹确认。
8. 保持单任务接口和现有业务语义不变。

# 非目标

- 不做后台 batch job、202/SSE/WebSocket 进度。
- 不做跨视图/跨页/全库全选。
- 不做撤销删除。
- 不做多 qB / 多下载器。
- 不删除已下载文件。
- 不批量重试卡住的 `SCRAPING` / `DOWNLOADING` / `TRANSCODING`；这些仍按单任务处理。

# Action 语义

| action   | 允许状态                  | 服务端操作                                  | 成功结果        |
| -------- | ------------------------- | ------------------------------------------- | --------------- |
| `pause`  | 有 qB torrent，且未暂停   | qB `torrents/stop`                          | `paused: true`  |
| `resume` | 有 qB torrent，且已暂停   | qB `torrents/start`                         | `paused: false` |
| `start`  | `QUEUED`                  | 清除取消标记 + 入队 acquire                 | `state: QUEUED` |
| `retry`  | `FAILED` / `NEEDS_REVIEW` | 清除取消标记 + 重置 `QUEUED` + 入队 acquire | `state: QUEUED` |
| `delete` | 任意                      | 取消 job + qB 删除 + PG 事务                | `deleted: true` |

幂等规则：

- `pause` 对已暂停任务、`resume` 对运行中任务 → 成功，`alreadyDone: true`。
- `start` 对已开始/已入库任务 → 成功，`alreadyDone: true`，不再入队。
- `retry` 对已经是 `QUEUED` 的任务 → 成功，`alreadyDone: true`，并修复可能丢失的入队。
- `delete` 对不存在的任务 → 成功，`alreadyDone: true`。
- `start` 对 `FAILED` / `NEEDS_REVIEW` → `INVALID_STATE`（应使用 retry）。
- `retry` 对 active/ready 状态 → `INVALID_STATE`（应使用 pause/delete）。
- `pause` / `resume` 无 torrent → `NO_TORRENT`。

# API 契约

```http
POST /api/admin/tasks/batch
```

请求：

```json
{
  "action": "pause",
  "ids": ["task-id-1", "task-id-2"]
}
```

约束：

- `ids` 去重，保留首次出现顺序。
- 1～100 个。
- 非法 action / 空 ids / 超过 100 → HTTP 400。
- 未登录 401；非管理员 403。

响应：HTTP 200，允许部分失败。

```json
{
  "action": "delete",
  "requested": 3,
  "succeeded": 2,
  "failed": 1,
  "results": [
    { "id": "task-1", "action": "delete", "ok": true, "deleted": true },
    { "id": "task-2", "action": "delete", "ok": true, "deleted": true },
    {
      "id": "task-3",
      "action": "delete",
      "ok": false,
      "code": "QB_FAILED",
      "message": "Could not remove the torrent from qBittorrent"
    }
  ]
}
```

错误码：

- `NOT_FOUND`
- `NO_TORRENT`
- `INVALID_STATE`
- `QB_FAILED`
- `INTERNAL`

结果字段：

- `pause` / `resume`：`paused: boolean`
- `start` / `retry`：`state: "QUEUED"`
- `delete`：`deleted: true`
- 幂等成功：`alreadyDone: true`
- 失败：`code` + 安全 message（不暴露 qB 内部 URL/凭据）

# 执行规则

- 单批最多 100，服务端按 item 并发 3。
- “并发 3”指 **一个 batch 请求内最多 3 个任务项同时处理**，不是 3 个 HTTP 请求，也不是 3 个 Worker 下载。
- 异步 I/O 重叠，不是 3 个 CPU 线程。
- 多个 batch 请求可以并存；Phase 1 不做全局信号量。
- 每个 item 独立处理；不做跨 item 事务。
- qB 逐任务调用，暂不使用 qB 多 hash fast path（qB 只返回整体 200，无法逐项归因）。
- `start` / `retry` 只负责入队 acquire；下载/转码由 Worker 按 `ACQUISITION_CONCURRENCY=3`、`TRANSCODE_CONCURRENCY=1` 异步执行。
- 服务端日志只记录 `action / requested / succeeded / failed`，不记录标题、magnet、qB 地址。

# 删除事务

qB 删除成功后，每个任务执行：

```ts
await prisma.$transaction(async (tx) => {
  await tx.rssItem.updateMany({
    where: { taskId: task.id },
    data: { state: 'IGNORED', taskId: null, error: 'Task deleted by admin' },
  })
  await tx.downloadTask.delete({ where: { id: task.id } })
})
```

- 只覆盖 DB 两步写；qB/Redis 不在事务内。
- qB 删除失败：保留任务、清除取消标记、RSS 不变。
- qB 成功但 DB 事务失败：任务保留、torrent 已删除；下次删除按 torrent 不存在处理并完成事务。

# 前端规则

## 选择模式

- 任务面板增加显式“批量选择”开关，默认关闭。
- 开启后每行显示 checkbox；顶部显示全选当前页、`已选 N / 共 M`（M 为当前页任务数）、批量操作栏。
- 关闭选择模式 / 切换 `未完成` / `已入库` / 切换分页 → 清空选择。
- 任务列表按 10 条/页前端分页；两个 tab 各自独立分页，切 tab 回第 1 页；页码只存组件 state，轮询保持当前页，当前页超界自动退到最后一页。
- 轮询刷新后，只保留仍存在于当前页的 selectedIds；已删除/已移动/不在当前页的任务自动移出。
- 全选只选当前页可见任务，不做跨页或全库全选。

## 操作栏

- 按选中项计算适用 action，只显示/启用适用项：
  - `pause`：有 torrent 且未暂停
  - `resume`：已暂停
  - `start`：`QUEUED` 且无 torrent
  - `retry`：`FAILED` / `NEEDS_REVIEW`
  - `delete`：全部
- 只有 `delete` 弹确认：“从 qBittorrent 移除种子，保留已下载文件，不可撤销”，显示数量和前 5 个标题。
- `pause` / `resume` / `start` / `retry` 不弹确认。
- 批量请求进行中：禁用 checkbox/操作按钮/单行操作，暂停轮询，显示 `处理中 X / Y`。
- 当前页最多 10 个任务，单次请求即可；API 仍接受最多 100 个任务 ID。
- 部分失败：成功项立即生效；失败项保留选中；结果弹窗列出失败原因；不自动重试。

## Demo 模式

- Demo 模式只修改本地 `demoTasks`，不调用 API。
- 明确标注为演示行为。

# 时序图

## 批量请求总览

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant UI as ManagePage
    participant API as API /tasks/batch
    participant PG as PostgreSQL
    participant Redis as Redis/BullMQ
    participant QB as qBittorrent
    participant Worker as Worker

    Admin->>UI: 批量选择 + 点击 action
    UI->>API: POST /admin/tasks/batch {action, ids}
    API->>API: session/admin guard + 参数校验
    API->>PG: 加载任务
    loop 每个任务，最多并发 3
        alt pause / resume
            API->>QB: 查询 + stop/start
        else start / retry
            API->>Redis: clear cancellation + enqueue acquire
            API->>PG: retry 时重置 QUEUED
        else delete
            API->>Redis: cancelTask
            API->>QB: delete(deleteFiles=false)
            API->>PG: transaction(RSS IGNORED + delete task)
        end
    end
    API-->>UI: 200 + results[]
    UI->>API: GET /admin/tasks
    Worker->>Redis: 消费 acquire/transcode
    Worker->>PG: 更新状态
```

## Pause / Resume

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant UI as ManagePage
    participant API as API
    participant PG as PostgreSQL
    participant QB as qBittorrent

    Admin->>UI: 选中任务，点击暂停/继续
    UI->>API: POST /admin/tasks/batch {action, ids}
    API->>PG: 加载任务
    loop 每个任务，最多并发 3
        API->>QB: GET torrents/info?hashes=...
        alt 无 torrent
            API->>API: NO_TORRENT
        else 已暂停 / 已运行
            API->>API: ok + alreadyDone
        else pause / resume
            API->>QB: POST torrents/stop|start
            API->>API: ok + paused
        end
    end
    API-->>UI: 200 + results[]
```

## Start / Retry + Worker

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant UI as ManagePage
    participant API as API
    participant PG as PostgreSQL
    participant Redis as Redis/BullMQ
    participant Worker as Worker
    participant QB as qBittorrent
    participant TW as Transcode Worker

    Admin->>UI: 选中任务，点击开始/重试
    UI->>API: POST /admin/tasks/batch {action, ids}
    API->>PG: 加载任务
    loop 每个任务，最多并发 3
        alt start: QUEUED
            API->>Redis: clearTaskCancellation + enqueue acquire
            API->>API: ok, state=QUEUED
        else retry: FAILED / NEEDS_REVIEW
            API->>Redis: clearTaskCancellation
            API->>PG: UPDATE state=QUEUED, progress=0
            API->>Redis: enqueue acquire
            API->>API: ok, state=QUEUED
        else 状态不适用
            API->>API: INVALID_STATE
        end
    end
    API-->>UI: 200 + results[]
    Worker->>Redis: 消费 acquire
    Worker->>PG: claim QUEUED -> SCRAPING
    Worker->>QB: 查找/添加 torrent
    Worker->>PG: DOWNLOADING
    loop 每 5 秒
        Worker->>QB: 读取快照
        Worker->>PG: 更新 progress
        alt 完成
            Worker->>PG: IDENTIFYING/TRANSCODING
            Worker->>Redis: enqueue transcode
        end
    end
    TW->>PG: READY
```

## Delete + PG Transaction

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant UI as ManagePage
    participant API as API
    participant PG as PostgreSQL
    participant Redis as Redis/BullMQ
    participant QB as qBittorrent
    participant Worker as Worker

    Admin->>UI: 选中任务，点击删除
    UI->>Admin: 确认弹窗（数量 + 保留文件）
    Admin->>UI: 确认
    UI->>API: POST /admin/tasks/batch {action: delete, ids}
    API->>PG: 加载任务
    loop 每个任务，最多并发 3
        API->>Redis: cancelTask
        API->>QB: POST torrents/delete (deleteFiles=false)
        alt qB 失败
            API->>Redis: clearTaskCancellation
            API->>API: QB_FAILED，任务保留
        else qB 成功或 torrent 不存在
            API->>PG: BEGIN
            API->>PG: RssItem -> IGNORED, taskId=null
            API->>PG: DELETE DownloadTask
            API->>PG: COMMIT
            API->>API: ok, deleted=true
        end
    end
    API-->>UI: 200 + results[]
    UI->>API: GET /admin/tasks
    QB->>QB: 提升下一个 queuedDL
    Worker->>Redis: active job 检查 cancel marker
```

# 测试矩阵

## Server

- DTO：空 ids、超过 100、去重、非法 action。
- 每个 action 的成功、幂等、`NOT_FOUND`、`NO_TORRENT`、`INVALID_STATE`。
- 部分成功：一个成功、一个 qB 失败，响应 200 且 results 正确。
- 并发：同一批最多 3 个 item 同时执行。
- delete：qB 失败保留任务；qB 成功/不存在时 RSS `IGNORED` + 任务删除；DB 事务回滚。
- start/retry：清取消标记、入队 acquire；retry 重置 state/progress/error。
- 未登录 401、非管理员 403。
- OpenAPI 契约更新。

## Web

- 批量模式开关、全选/半选、计数。
- 切换视图/分页清空选择；轮询 prune 当前页失效项。
- 每个 action 的适用性计算。
- 只有 delete 弹确认；其他不弹。
- 部分失败弹窗；失败项保留选中。
- 请求中禁用交互、暂停轮询。
- 当前页选择单次请求（最多 10 个 ID）。
- Demo 模式本地行为。
- 390px 移动端布局。

## Integration

- 真实 PG + Redis + fake qB：
  - 批量 delete 成功/qB 失败。
  - 批量 pause/resume 混合状态。
  - 批量 start/retry 入队。
  - 删除事务：RSS 与任务同成同败。

# 验收标准

- [ ] issue 与 `docs/architecture/task-batch-actions.md` 冻结并一致。
- [ ] `POST /api/admin/tasks/batch` 支持 5 个 action、最多 100、逐项结果。
- [ ] 服务端批内并发 3；删除每项使用 PG 事务。
- [ ] `/manage` 批量选择、全选/半选、切换视图/分页清空、轮询 prune 当前页。
- [ ] 仅 delete 确认；其他 action 不确认。
- [ ] 部分失败结果弹窗；失败项保留选中。
- [ ] 现有单任务接口和 532+ 单测不变。
- [ ] server/web typecheck、unit、integration、build、OpenAPI 通过。
- [ ] 本地真实 PG/Redis 验证；CI required checks 通过。
- [ ] PR squash merge。

# 边界

- 不做后台 batch job/SSE；Phase 1 同步分批。
- 不做跨视图全选、撤销、文件删除。
- 不做 active/stuck 任务的批量 retry。
- qB 逐任务调用，暂不做多 hash fast path。
- 单 qB、单 Worker 部署假设不变。
- PG 事务只覆盖 DB 两步写，不覆盖 qB/Redis。
