# qB download snapshot and lifecycle architecture

> Frozen by GitHub issue #4: https://github.com/Monsteer714/easybangumi/issues/4
> This document is the implementation contract. Change the issue and this file together.

# 背景

当前 `/manage` 的任务状态主要来自 `DownloadTask`（DB state/progress），Worker monitor 每 5 秒从 qBittorrent 同步一次；UI 每 10 秒读取 API。结果是：

- `queuedDL`、`stalledDL`、`stoppedDL` 等 qB 状态没有暴露，UI 只能显示“解析中/下载中/已暂停”等粗粒度状态。
- 进度、速度、ETA 最多有约 15 秒延迟。
- 删除任务只允许 `FAILED` / `NEEDS_REVIEW`；删除活动任务会被拒绝。
- qB 删除失败时仍会删除 DB 任务，可能出现“UI 里没了，qB 还在下载”。
- qB 队列达到并发上限后，删除 active 任务、下一个 queued 自动开始，这个过程无法被 UI 可靠展示。

本 issue 冻结目标架构、API 契约和测试矩阵。实现按本 issue 执行。

# 目标

1. 下载阶段以 qBittorrent 快照作为 UI 的权威数据源。
2. Worker monitor 继续负责下载生命周期事务，但不再承担 UI 进度同步的唯一职责。
3. 所有下载任务都可以从 UI 删除，并把对应种子踢出 qB 队列。
4. 暂停/继续/删除按钮、标签、进度条与 qB 实际状态一致。
5. 删除 active 任务后，qB 自动提升下一个 queued 任务，UI 下一次刷新显示正确的下载状态。

# 非目标

- 不实现多下载器实例；保持单 qB 配置。
- 不实现 SSE；继续使用轮询。
- 不删除已下载文件；删除只移除 qB 种子（`deleteFiles=false`）。
- 不由应用实现 qB 并发队列调度；qB 继续负责并发上限和 queued 自动提升。
- 不改变 HLS/转码/字幕/弹幕边界。

# 冻结架构

```mermaid
sequenceDiagram
    autonumber
    participant U as ManagePage
    participant A as API /tasks
    participant S as QbSnapshotService
    participant W as Worker Monitor
    participant Q as qBittorrent
    participant D as PostgreSQL
    participant T as Transcode Worker

    loop UI 每 10 秒
        U->>A: GET /admin/tasks
        A->>D: 查询 DownloadTask
        A->>S: getSnapshot()
        alt 快照有效
            S-->>A: torrent 快照
        else 快照过期
            S->>Q: GET torrents/info
            Q-->>S: state/progress/dlspeed/eta
            S-->>A: torrent 快照
        end
        A-->>U: TaskItem + downloadState/progress/speed/eta + downloads 汇总
    end

    loop Worker 每 5 秒
        W->>S: getSnapshot(允许 force)
        S-->>W: torrent 快照
        W->>D: 认领任务、回填 infohash/tag、同步 fallback 进度
        alt 下载完成
            W->>W: finalizeDownload()
            W->>T: enqueueTranscode()
            T->>D: TRANSCODING → READY
        else 停滞/超时/5 分钟未出现
            W->>D: FAILED + STALLED/TIMEOUT
        end
    end

    U->>A: DELETE /admin/tasks/:id
    A->>D: 读取任务
    A->>Q: POST torrents/delete (deleteFiles=false)
    alt qB 删除失败
        A-->>U: 错误；保留 DB 任务，允许重试
    else qB 删除成功或 torrent 已不存在
        A->>D: 取消关联 job 后删除任务
        Q->>Q: 自动提升下一个 queuedDL
        A-->>U: deleted
        U->>A: 下一次轮询看到下一个任务 downloading
    end
```

核心原则：

- **API** 只做读模型和操作入口；按需读 qB 快照，不维护自己的后台轮询循环。
- **QbSnapshotService** 使用进程内缓存 + single-flight，TTL 3 秒；API 和 Worker 是两个进程，各自持有缓存。qB 请求量被限制在每进程约 1 次 / 3 秒，跨进程 Redis 快照缓存不是正确性前提。
- **Worker monitor** 保留下载生命周期事务：完成检测、`finalizeDownload`、`startTranscode`、停滞/超时/未出现检测、hash/tag 认领。
- **DB progress** 仍可由 monitor 写回，作为 qB 故障时的 fallback 和统计，不再是 UI 下载进度的唯一来源。
- **qB** 继续负责实际下载、并发上限和 queued 自动提升。
- **Transcode worker** 只负责转码执行和最终 `READY`。

# API 契约

## TaskItem 新增字段

```ts
export type DownloadState =
  'downloading' | 'queued' | 'stalled' | 'paused' | 'seeding' | 'checking' | 'error' | 'unknown'

export interface TaskItem extends DownloadTask {
  paused: boolean
  downloadState: DownloadState | null
  downloadProgress: number | null // 0..100
  downloadSpeedBps: number | null
  downloadEtaSec: number | null
  torrentState: string | null // 原始 qB state，诊断用
  downloadStale: boolean // qB 快照不可用或任务无 torrent
}
```

## TaskListResult 新增汇总

```ts
export interface DownloadSummary {
  total: number
  downloading: number
  queued: number
  stalled: number
  paused: number
  seeding: number
  checking: number
  error: number
  unknown: number
  stale: boolean
}

export interface TaskListResult {
  items: TaskItem[]
  // ...existing pagination
  downloads: DownloadSummary
}
```

`downloads` 用于状态栏；按 qB 快照聚合所有带 infohash 的任务，不受当前分页影响。

## qB 状态映射

| qB state                                                                 | downloadState      | UI 标签           |
| ------------------------------------------------------------------------ | ------------------ | ----------------- |
| `downloading`, `forcedDL`                                                | `downloading`      | 下载中            |
| `queuedDL`                                                               | `queued`           | 等待下载          |
| `stalledDL`                                                              | `stalled`          | 下载阻塞          |
| `stoppedDL`, `pausedDL`                                                  | `paused`           | 已暂停            |
| `uploading`, `forcedUP`, `stalledUP`, `queuedUP`                         | `seeding`          | 做种中            |
| `pausedUP`, `stoppedUP`                                                  | `paused`           | 已暂停            |
| `checkingDL`, `checkingUP`, `checkingResumeData`, `allocating`, `metaDL` | `checking`         | 校验中/获取元数据 |
| `error`, `missingFiles`                                                  | `error`            | 错误              |
| 其他/无 torrent                                                          | `unknown` / `null` | 未知              |

## 操作语义

### 暂停

- 所有有 qB torrent 的任务都可暂停，不再限制 DB `DOWNLOADING`。
- 已停止/暂停 → 幂等返回 `paused: true`。
- qB 无 torrent → 409 Conflict。

### 继续

- 已停止/暂停 → qB `start`；已在运行 → 幂等返回。
- qB 无 torrent → 409 Conflict。

### 删除

- 所有 DB 状态都可删除。
- qB 删除成功或 torrent 不存在 → 删除 DB 任务。
- qB 删除失败 → 不删除 DB 任务，返回 502，UI 提示重试。
- qB 禁用或无 infohash → 直接删除 DB 任务。
- 删除前取消/隔离关联的 acquire/transcode job，避免 Worker 在删除后重新加种或写回任务。
- 删除成功后把关联 `RssItem` 标记为 `IGNORED`；下一轮 RSS 同步跳过该条目，不能重建任务或重新加种。

# HTTP torrent infohash 与重复处理

- acquire 阶段由 `QbittorrentService.prepareTorrentSource()` 只解析/下载一次来源：magnet 直接使用 `parseMagnet()` 的 v1 infohash；HTTP `.torrent` 在提交给 qB 前解析 bencoded `info` 字典并计算 SHA-1（v1 infohash），不依赖 Mikan URL 文件名。
- v2-only 或畸形 `.torrent` 解析失败时记录 warning 并保留原直接添加路径；此时 qB 409 仍按原有失败语义记录。
- 计算出 infohash 后先查 `DownloadTask.infohash`：命中已有任务时复用旧任务；旧任务未绑定且处于 `FAILED`/`QUEUED` 时补绑定并重新入队；旧任务绑定到不同 anime/episode 时，把新 `RssItem` 标为 `NEEDS_REVIEW` 而不改旧绑定。
- 兼容的重复来源不再创建失败任务：当前重复任务的关联 `RssItem` 标为 `IGNORED`（error 写明已有任务 id/title），重复 `DownloadTask` 在事务中删除，acquire job 正常结束；旧任务与其他 qB 种子保持不变。
- 添加前用 `DownloadTask.infohash` 唯一约束为当前任务原子占位；并发写入收到 Prisma P2002 时重新按 infohash 查已有任务并走重复处理，qB `DuplicateTorrentError`（HTTP 409，携带已算出的 infohash）作为最后兜底。
- DB 没有任务但 qB 快照已有相同 infohash 的种子时，按 infohash 认领现有种子并继续 monitor/finalize，不改写 qB tag。
- 当前任务已有 infohash 与本次解析结果不一致时直接失败：`Torrent source infohash changed from <old> to <new>`，不覆盖、不添加。

# UI 行为

- 所有任务行都显示删除按钮。
- 下载阶段优先使用 `downloadState` 渲染标签、进度条、速度、ETA。
- 操作按钮：
  - `downloading` / `queued` / `stalled`：显示暂停。
  - `paused`：显示继续。
  - `seeding`：显示暂停/删除（按 qB 状态）。
  - `error` / `unknown`：显示重试/删除（重试仍走现有任务重试）。
- 删除确认文案：从 qB 移除种子，保留已下载文件。
- 删除成功后立即从本地列表移除，并刷新；下一次轮询显示 qB 自动提升的 queued 任务。
- 状态栏使用 `downloads` 汇总显示下载中、等待、阻塞、暂停、做种。

# 测试矩阵

## Server

- `QbSnapshotService`：TTL、single-flight、force refresh、qB 故障返回 stale。
- `listTasks/getTask`：所有 qB 状态映射、进度/速度/ETA、无 torrent、qB 禁用、qB 故障 fallback。
- 删除：`QUEUED/SCRAPING/DOWNLOADING/IDENTIFYING/TRANSCODING/SEEDING/READY/FAILED/NEEDS_REVIEW` 全部可删；qB 删除成功/失败/不存在/禁用/无 hash；关联 `RssItem` 变为 `IGNORED` 且下一轮同步不重建。
- 暂停/继续：downloading、queued、stalled、stopped、seeding；qB 无 torrent。
- 并发场景：active + queued，删除 active 后 fake qB 提升 queued；下一次 `listTasks` 返回 queued 任务 `downloadState=downloading`、正确进度。
- 删除竞态：删除后 acquire/transcode job 被取消；Worker 不会重新创建任务或重新加种。
- 汇总：`downloads` 计数与 qB 快照一致。

## Web

Web 测试由 Vitest + React Testing Library + jsdom 覆盖（`web/src/pages/ManagePage.test.tsx`）。

- 所有任务状态显示删除按钮。
- qB 状态 → 标签/进度条/按钮：
  - downloading → 下载中 + 暂停
  - queued → 等待下载 + 暂停
  - stalled → 下载阻塞 + 暂停
  - paused → 已暂停 + 继续
  - seeding → 做种中
  - error → 错误
- 进度条使用 `downloadProgress`，不回退到旧 DB 值（除非 `downloadStale`）。
- 删除确认、删除失败提示、删除成功后行移除。
- 并发场景：删除 active 后刷新，queued 行变为下载中，状态栏计数变化。

# 验收标准

- [ ] Issue 中的架构、API 契约、状态映射冻结并合并到 `docs/`。
- [ ] qB 快照服务被 API 和 Worker 共享，qB 请求不翻倍。
- [ ] 所有任务状态可删除，qB 失败不丢任务。
- [ ] UI 显示真实 qB 下载状态、进度、暂停/继续/删除。
- [ ] 删除 active 后 qB 自动提升 queued，UI 下一次刷新正确显示。
- [ ] server typecheck/test/build 通过。
- [ ] web typecheck/build/test 通过。
- [ ] 文档更新 `docs/ARCHITECTURE.md`、`docs/frontend-api.md`、`docs/api/openapi.yaml`。
