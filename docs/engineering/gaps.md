# 工程现状与缺口矩阵

> 评估日期：2026-12-08  
> 基线 commit：`401cd6b`（`feat(acquisitions): map absolute episodes into seasons`）  
> 评估范围：需求与架构、代码质量、测试、CI/CD、部署、运维、安全、数据、发布流程、前端体验与性能。
> 结论：功能和文档成熟度较高，但自动化交付、真实环境验证、运维与恢复仍未闭环。当前更接近“能跑、能测、能人工审查”，还不是“持续可交付、可运维、可恢复”。
> CI 优先级路线：[ci-roadmap.md](./ci-roadmap.md)

## 1. 评估方法与证据

本次评估只记录实际检查过的内容；未执行的验证明确标为“未验证”。

已执行：

| 检查                                    | 结果                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cd server && npm run typecheck`        | 通过                                                                                                                                                                                                                                                                                      |
| `cd server && npm test`                 | 557 个单测通过                                                                                                                                                                                                                                                                            |
| `cd server && npm run test:integration` | 18 个 PG/Redis 集成测试通过                                                                                                                                                                                                                                                               |
| `cd server && npm run build`            | 通过                                                                                                                                                                                                                                                                                      |
| `cd web && npm run typecheck`           | 通过                                                                                                                                                                                                                                                                                      |
| `npm run lint`                          | 通过                                                                                                                                                                                                                                                                                      |
| `npm run format:check`                  | 通过                                                                                                                                                                                                                                                                                      |
| `cd web && npm test`                    | 12 个测试文件、95 个测试通过                                                                                                                                                                                                                                                              |
| `cd web && npm run build`               | 通过；Vite 提示存在大于 500 kB 的 chunk                                                                                                                                                                                                                                                   |
| `GET /api/health`                       | `200`                                                                                                                                                                                                                                                                                     |
| `GET /api/admin/system/status`          | DB/Redis 正常，worker 在线，acquisition/transcode 队列 `wait=0`                                                                                                                                                                                                                           |
| 播放回归                                | 冰之城墙 S2E10、药屋少女 S3E8/E9：`200`，Range `206`                                                                                                                                                                                                                                      |
| 数据库不变量                            | `airedEpisodes > totalEpisodes` 为 0；越界 provisional 为 0                                                                                                                                                                                                                               |
| `npm audit --omit=dev`（server）        | 当时未报告生产依赖漏洞                                                                                                                                                                                                                                                                    |
| 仓库结构检查                            | 已有 `.github/workflows/ci.yml`（server openapi:check/typecheck/test/build，web api:check/typecheck/build）和 `CONTRIBUTING.md`/PR 模板；`main` 已启用 branch protection；web 无 test script；无 ESLint/Prettier 配置；无 LICENSE/CHANGELOG/SECURITY；已有 OpenAPI 生成契约和前端生成类型 |

未执行，不能视为已验证：

- 完整生产 `docker compose` 启动、Caddy TLS、`forward_auth` 媒体鉴权（CI Docker job 仅做配置校验与最小本地 smoke，不覆盖 TLS/发布）
- 生产环境 qBittorrent/Bangumi 实网行为
- 多设备/多浏览器放映室同步
- 备份与恢复演练
- 压测、容量测试、长时间稳定性测试

补充观察：

- 2026-12-08 约 10:20，API 进程仍在、3000 端口仍监听，但所有请求超时，进程 CPU 约 95%、状态 `UN`；worker 已退出。约 11:48 手动重启后恢复。机器在 11:04–11:42 有多次 Maintenance Sleep/Deep Idle；根因未确认。该事件说明当前缺少进程守护、外部 uptime 告警和异常自动恢复。
- `Anime.episodeOffset` 与 Koori/药屋/千岁的具体映射值已写入本地数据库，但没有对应的数据迁移/seed。新环境只有字段默认值 0，需要在 Review 中重新配置。
- Koori 繁日的旧 MP4（约 309 MB）和药屋移动前的 HLS 目录仍在磁盘上；药屋目录仍被 MediaSource 引用，Koori 文件属于无数据库引用的孤儿文件。当前没有媒体清理策略。

## 2. 成熟度总览

等级定义：

- **L0 临时**：靠人工记忆和手工操作。
- **L1 可重复**：有文档/脚本，但仍需人工执行。
- **L2 自动化**：关键路径由工具自动执行并可重复验证。
- **L3 可运营**：有监控、告警、备份、回滚和明确 SLO。

| 能力             | 当前  | 目标 | 说明                                                                                                                                 |
| ---------------- | ----- | ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 需求与范围       | L2    | L3   | 边界文档清楚，缺少需求到测试的追踪                                                                                                   |
| 架构与设计       | L2    | L3   | 架构/解析器/API 文档完整，缺少 ADR 和威胁模型                                                                                        |
| 后端代码质量     | L3    | L3   | strict TS、557 单测 + 18 集成测试；ESLint/Prettier 已进 CI                                                                           |
| 前端代码质量     | L3    | L3   | 95 个 Vitest 测试；根目录 ESLint/Prettier 已进 CI；coverage baseline lines 35.14%                                                    |
| 测试体系         | L2    | L3   | 单测/集成/前端组件测试和静态检查已有；E2E、可访问性、coverage 阈值缺失                                                               |
| CI/CD            | L2    | L3   | PR/push 有 contract/typecheck/test/integration/build、root lint/format 和 Docker 镜像/compose smoke job（待验证）；无 E2E/发布流水线 |
| 部署             | L1    | L3   | Compose/Caddy 配置存在；CI 仅覆盖最小本地 smoke，完整生产运行和 TLS 未验证                                                           |
| 可观测性         | L1    | L3   | health、status、heartbeat 有；无 metrics/日志聚合/追踪                                                                               |
| 告警与守护       | L0    | L3   | 无 uptime 告警、无进程守护；已有 API 挂起事件                                                                                        |
| 安全             | L1–L2 | L3   | 认证/守卫/SSRF/Helmet 有；无限流、审计、依赖/secret 扫描                                                                             |
| 数据与备份       | L0–L1 | L3   | Prisma migrations 有；无备份恢复、无保留/清理策略                                                                                    |
| 发布与版本       | L1    | L3   | commit 审查有；无 semver/CHANGELOG/回滚/发布清单                                                                                     |
| 文档与协作       | L2    | L3   | 技术文档和贡献指南强；缺 LICENSE/SECURITY/issue 模板/ADR                                                                             |
| 可访问性与兼容性 | L1    | L3   | 手工看过 390/1440；无自动化 a11y、无跨浏览器矩阵                                                                                     |
| 性能与容量       | L0–L1 | L3   | 有带宽估算；无压测、无队列/转码容量基准                                                                                              |

## 3. 已经具备的能力

- **范围边界**：`docs/REQUIREMENTS.md` 明确单档 HLS、字幕简化、不做弹幕等非目标，避免把边界当缺陷。
- **架构文档**：`docs/ARCHITECTURE.md`、`docs/parser-engine.md`、`docs/frontend-api.md` 覆盖模块、数据模型、API、解析、同步和部署。
- **后端测试**：557 个单测 + 18 个 PG/Redis 集成测试；解析器有 golden corpus 和属性测试。
- **前端测试**：12 个测试文件、95 个 Vitest 测试；覆盖 API 映射、LibraryContext、播放页、管理页和主要页面。
- **静态检查**：根目录 ESLint 10 + Prettier 3；`eslint . --max-warnings=0` 和 `prettier . --check` 已进入 CI，并配置完整 React Hooks v7 recommended。
- **类型安全**：前后端 strict TypeScript，`typecheck` 和 `build` 是明确门槛。
- **提交审查**：独立 `commit-reviewer` + Git hooks，findings 阻断提交；比一般个人项目严格。
- **基础安全**：Session/Admin Guard、SSRF 防护、Helmet、SameSite Cookie、Secure Cookie 生产校验、非 root 容器。
- **基础运维接口**：`/api/health`、`/api/admin/system/status`、worker heartbeat、队列计数、任务停滞/超时计数。
- **基础 CI**：PR/push workflow 已配置 OpenAPI 生成物校验、前后端 typecheck、后端单测/集成测试、前端测试、root lint/format、build，以及 Docker 镜像构建/compose 最小 smoke（check 名称固定为 `Docker / build, compose, smoke`，待 CI 实际运行验证且尚未确认进入 branch protection）；`main` 已要求 PR、required checks（含 `codecov/patch`）和 squash-only 合并；集成/E2E/nightly 和镜像推送/扫描尚未加入；完整 TLS/staging 未验证。
- **部署骨架**：多阶段 Dockerfile、Postgres/Redis healthcheck、API healthcheck、Caddy 配置、Prisma migrations。

## 4. 缺口矩阵

优先级：

- **P0**：不解决就不能称为可持续交付/可上线。
- **P1**：上线后很快会遇到，或显著增加故障风险。
- **P2**：成熟度提升项，不阻塞当前私人自托管。

### 4.1 需求、架构与文档

| ID     | 现状（证据）                                                                  | 缺口/风险                                                                | 影响                                                                        | 优先级 | 下一步与验收                                                          |
| ------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------- |
| DOC-01 | 需求边界、架构、解析器、API 文档齐全                                          | 无 ADR，关键决策只存在于长文档和提交历史                                 | 后续变更难以追溯“为什么这样设计”                                            | P2     | 新增 `docs/adr/`，每个高风险决策一篇 ADR                              |
| DOC-02 | OpenAPI 由 `server/contract/` 生成，前端类型由 `web/src/api/schema.d.ts` 生成 | 生成物未接入 CI；未用真实 API 响应做运行时契约校验；Socket.IO 事件仍手写 | 后端字段改名会在 typecheck/生成阶段暴露，但运行时序列化和异步事件仍可能漂移 | P1     | CI 执行 `openapi:check`/`api:check`；增加 Postgres/Redis API 契约测试 |
| DOC-03 | `CONTRIBUTING.md` 和 PR 模板已加入；仍无 LICENSE、CHANGELOG、SECURITY         | 发布、许可和漏洞报告没有标准入口                                         | 外部贡献/审计/发布仍不可复用                                                | P2     | 补 LICENSE/CHANGELOG/SECURITY；issue 模板和发布流程后续补齐           |
| DOC-04 | 需求文档有边界，但没有需求 ID 到测试的映射                                    | 无法证明每条需求被覆盖                                                   | 回归时不知道哪些测试对应哪些需求                                            | P2     | 在需求文档加 ID，测试标题/文件引用需求 ID                             |
| DOC-05 | 有安全实现，但无威胁模型                                                      | 媒体鉴权、管理员权限、RSS/磁力输入的信任边界未成文                       | 安全评审依赖个人经验                                                        | P2     | 新增 threat model：资产、入口、信任边界、缓解措施                     |

### 4.2 代码质量与测试

| ID      | 现状（证据）                                                                                           | 缺口/风险                                                                         | 影响                                          | 优先级 | 下一步与验收                                                          |
| ------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------- | ------ | --------------------------------------------------------------------- |
| TEST-01 | server 有 557 个单测 + 18 个集成测试                                                                   | 单测仍以 mock Prisma/Redis/网络为主                                               | 真实 SQL、迁移、Redis/BullMQ 行为可能未被覆盖 | P1     | 继续扩大 PostgreSQL/Redis 集成覆盖                                    |
| TEST-02 | web 有 Vitest + Testing Library，95 个测试                                                             | 测试不覆盖真实浏览器媒体、Socket.IO 和 E2E                                        | 跨页面旅程和真实链路仍靠手工检查              | P1     | 补 Playwright smoke、a11y 和视觉回归                                  |
| TEST-03 | 临时 Playwright 脚本在仓库外                                                                           | 无提交到仓库的 E2E smoke                                                          | 关键用户旅程没有可重复自动验证                | P0     | 提交 Playwright：登录、首页、详情、播放、Review 绑定、任务确认        |
| TEST-04 | V8 coverage baseline、Vitest floor、Codecov flags/components 与 required `codecov/patch`               | Threshold/ratchet 仍由显式 PR 调整；Project Coverage 与组件 status 需 Codecov Pro | 覆盖率趋势与新增代码缺口需持续观察            | P1     | 必要时升级 Pro 后验证 project/component checks；按需启用 carryforward |
| TEST-05 | 根目录 ESLint 10 + Prettier 3；完整 React Hooks v7 recommended；CI `--max-warnings=0` + `format:check` | 暂无类型感知 lint 规则                                                            | 部分异步/类型错误仍需 tsc/测试发现            | P2     | 后续启用 `projectService` 和类型感知规则                              |
| TEST-06 | 无前端 Error Boundary；build 有 >500 kB chunk 警告                                                     | 单点渲染错误可能白屏；首屏体积偏大                                                | 前端稳定性/性能风险                           | P1     | 加 Error Boundary；按路由拆包并设 bundle 预算                         |
| TEST-07 | 手工检查 390/1440                                                                                      | 无 axe/可访问性自动化，无跨浏览器矩阵                                             | 键盘/读屏/移动端回归不可控                    | P2     | 加 axe smoke；明确 Chrome/Safari/Firefox 支持矩阵                     |

### 4.3 CI/CD 与发布

| ID    | 现状（证据）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 缺口/风险                                                                                                                                                                     | 影响                                                | 优先级 | 下一步与验收                                                                                                                                                   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI-01 | 有 `.github/workflows/ci.yml`：server `openapi:check → prisma generate → typecheck → coverage → integration coverage → build`，web `api:check → typecheck → coverage → build`，quality `npm ci → lint → format:check`，docker `docker compose config -q`（local + production override）→ postgres/redis → tools（migrate + admin bootstrap）→ api/web → web edge HTML/assets/SPA/404/API health/DB read；CI 本地构建 runtime/tools/web 镜像（tag `ci`，不推送，独立 GHA cache）并上传 smoke diagnostics，check 名称为 `Docker / build, compose, smoke`；Codecov 上传 unit/integration/web flag，required checks 含 `codecov/patch`；`main` 已启用 branch protection、required checks 和 squash-only 合并 | Docker job 为本地最小 smoke（待 CI 实际运行验证，且未纳入 branch protection），不覆盖 TLS/staging/镜像推送；无夜间 external/E2E；Codecov project/component checks 需 Pro 计划 | 代码和契约回归已自动阻断；环境/真实链路回归仍靠人工 | P1     | CI 实际运行并验证 Docker job，再按需纳入 required checks，补 TLS/staging 完整 smoke；补 nightly、E2E、镜像发布/扫描；Pro 计划下再验证 project/component checks |
| CI-02 | 本地与 production override Compose 配置已有，Docker CI 仅做 config 校验和本地 smoke                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 无 staging 环境                                                                                                                                                               | 无法在接近生产的环境做发布前验证                    | P0     | 建 staging compose/Caddy，跑完整 smoke 后再发布                                                                                                                |
| CI-03 | CI 本地构建 runtime/tools/web 镜像（tag `ci`，push: false）并用于 smoke                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 镜像推送/发布、漏洞扫描和 SBOM 尚未配置                                                                                                                                       | 供应链风险                                          | P1     | 发布流水线：语义化 tag、推送 GHCR、可选 Trivy/Grype 扫描与 SBOM                                                                                                |
| CI-04 | commit 审查是本地 gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 只覆盖 OpenCode shell 提交，可被 `--no-verify` 或未安装 hooks 的 checkout 绕过                                                                                                | 不能当作组织级强制审查                              | P1     | CI 上补 required checks；理解并记录 gate 边界                                                                                                                  |
| CI-05 | 无 semver tag/CHANGELOG/回滚说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 发布不可追踪，迁移失败无标准回滚                                                                                                                                              | 线上故障恢复依赖个人                                | P1     | 发布清单：tag、CHANGELOG、迁移前备份、回滚步骤                                                                                                                 |
| CI-06 | 数据库映射值只存在本地                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 新环境不会自动得到 Koori `-14`、药屋 `-48`、千岁第二季 `-13` 等映射                                                                                                           | 换环境后同类资源重新进入 Review                     | P1     | 把可复用映射写入 seed/数据迁移，或提供导入脚本                                                                                                                 |

### 4.4 部署与运维

| ID     | 现状（证据）                                                                                                                                                                                             | 缺口/风险                                                                                                | 影响                            | 优先级 | 下一步与验收                                                                |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ | --------------------------------------------------------------------------- |
| OPS-01 | Compose、Dockerfile、Caddyfile 已写；Docker CI job（待 CI 实际运行验证）校验 local + production override `docker compose config -q`，并跑最小本地 smoke（迁移、admin bootstrap、web edge 前端/API 检查） | 完整生产 compose 运行、Caddy TLS、`forward_auth` 媒体鉴权和 staging 未验证；CI 本地 smoke 不覆盖这些路径 | 生产入口可能不可用或媒体未鉴权  | P0     | 在目标机器执行完整部署并记录结果；补 staging 完整 smoke 与 TLS/媒体鉴权验证 |
| OPS-02 | qBittorrent/Bangumi 本地实测                                                                                                                                                                             | 生产网络、代理、限速、认证未验证                                                                         | 上线后可能无法添加种子/刮削     | P1     | staging 跑真实 RSS、磁力、完成、转码、播放闭环                              |
| OPS-03 | 本地用 `nohup` 启动                                                                                                                                                                                      | 无 launchd/pm2/systemd 守护                                                                              | 进程退出/机器休眠后不会自动恢复 | P0     | 配进程守护 + 自动重启 + 启动日志                                            |
| OPS-04 | health/status/heartbeat 有                                                                                                                                                                               | 无 Prometheus metrics、无结构化日志聚合、无 tracing                                                      | 故障只能靠翻日志                | P1     | 加 `/metrics` 或等价指标；统一 JSON 日志；关键请求 trace                    |
| OPS-05 | 无外部 uptime 告警                                                                                                                                                                                       | API 挂起 8 小时无人知道                                                                                  | 可用性不可观测                  | P0     | 外部探活（health + 播放 206）+ 告警渠道                                     |
| OPS-06 | Phase 4 明确未实现备份                                                                                                                                                                                   | 无 PostgreSQL dump/restore 演练、无媒体备份策略                                                          | 数据丢失不可恢复                | P0     | 每日 dump + 保留策略 + 至少一次恢复演练，记录 RPO/RTO                       |
| OPS-07 | 无媒体清理/保留策略                                                                                                                                                                                      | Koori 旧 MP4 等孤儿文件占用空间                                                                          | 磁盘长期膨胀                    | P1     | 定期扫描无 DB 引用的文件，先 dry-run 再删除                                 |
| OPS-08 | worker healthcheck 被禁用                                                                                                                                                                                | worker 挂了 API 仍可能看起来正常                                                                         | 下载/转码静默停止               | P1     | 增加 worker 外部心跳告警（已有 heartbeat，可接监控）                        |
| OPS-09 | 单 worker、进程内锁、内存计时器                                                                                                                                                                          | 多副本会重复处理/计时重置                                                                                | 不能水平扩展                    | P2     | 明确单实例部署；如扩容，引入外部锁/持久化计时                               |
| OPS-10 | 无 SLO/容量基线                                                                                                                                                                                          | 不知道转码/下载/播放的容量上限                                                                           | 无法做容量规划                  | P2     | 记录单机并发转码、队列等待、播放带宽基线                                    |

### 4.5 安全与数据

| ID     | 现状（证据）                          | 缺口/风险                    | 影响                        | 优先级 | 下一步与验收                                        |
| ------ | ------------------------------------- | ---------------------------- | --------------------------- | ------ | --------------------------------------------------- |
| SEC-01 | 登录有 Session/Admin Guard            | 无登录速率限制/暴力破解防护  | 公网暴露时风险高            | P1     | 加 IP/账号维度限流、失败退避、告警                  |
| SEC-02 | Cookie SameSite=Lax                   | 无 CSRF token/审计日志       | 管理操作追溯和跨站防护不足  | P1     | 评估 CSRF 方案；记录管理员关键操作审计              |
| SEC-03 | 无依赖/secret/SBOM 流水线             | 依赖漏洞和误提交密钥只能靠人 | 供应链风险                  | P1     | CI 加 `npm audit`/Dependabot/secret scan，生成 SBOM |
| SEC-04 | 媒体鉴权有 API 路径，Caddy 直出未启用 | `forward_auth` 方案未验证    | 媒体可能公开或不可用        | P0     | 启用并验证 Caddy `forward_auth`，或保持 API 直出    |
| SEC-05 | `.env` 本地管理                       | 无 secrets manager/轮换策略  | 部署时容易复制/泄露         | P1     | 生产用部署平台 secrets；明确轮换步骤                |
| SEC-06 | 数据库不变量靠人工审计                | 无 CI 数据质量检查           | 迁移/同步可能重新引入脏数据 | P2     | 加只读审计脚本：aired、provisional、绑定一致性      |
| SEC-07 | 私人站点、无公开注册                  | 无隐私政策/版权说明          | 公开部署时合规风险          | P2     | 保持私人范围；如公开，补隐私/版权/下架流程          |

### 4.6 前端、可访问性与性能

| ID    | 现状（证据）            | 缺口/风险                    | 影响                    | 优先级 | 下一步与验收                                  |
| ----- | ----------------------- | ---------------------------- | ----------------------- | ------ | --------------------------------------------- |
| FE-01 | 手工检查桌面/390px      | 无自动化视觉/交互回归        | 布局回归靠人眼          | P2     | Playwright 截图对比 + 关键断点断言            |
| FE-02 | 无 axe 测试             | 可访问性只靠零散 aria        | 键盘/读屏体验不可控     | P2     | 加 axe smoke，修复 critical/serious           |
| FE-03 | 无跨浏览器矩阵          | 只验证 Chromium              | Safari/Firefox 可能异常 | P2     | 明确支持矩阵，至少 Safari smoke               |
| FE-04 | 无压测/性能预算         | 首屏、播放、管理页无性能基线 | 大库/慢网下体验未知     | P2     | 记录 Lighthouse/首屏预算；大目录分页/虚拟列表 |
| FE-05 | Demo 数据与生产数据并存 | 依赖 `DEMO_MODE`/seed 纪律   | 误把 mock 当生产        | P1     | CI/启动检查：生产模式禁止 demo 入口；文档标注 |

## 5. P0 最小闭环

按顺序完成即可从“能跑”进入“可持续交付”：

1. **CI 流水线**
   - 触发：push / PR
   - 步骤：install、typecheck、test、build、prisma validate、Docker build
   - 验收：main 分支 required check 绿灯才可合并

2. **Staging + 真实部署验证**
   - `docker compose` 全量启动，迁移、Caddy TLS、媒体鉴权、重启恢复
   - 验收：从零环境按文档部署成功，记录命令和结果

3. **Playwright E2E smoke**
   - 登录 → 首页 → 详情 → 播放 → 管理页 Review 绑定 → 任务确认
   - 验收：CI 中可重复运行，失败附截图/视频

4. **前端测试**
   - 已完成：映射、Context、播放页、管理页和主要页面 smoke
   - 后续：Playwright 登录/目录/播放错误/Review 绑定

5. **备份与恢复**
   - PostgreSQL 定时 dump、媒体保留策略、恢复演练
   - 验收：从备份恢复到一个空库并完成播放 smoke

6. **守护与告警**
   - launchd/pm2/systemd + 外部 uptime + worker heartbeat 告警
   - 验收：手动 kill 进程后自动拉起；API 超时 1 分钟内告警

7. **发布清单**
   - tag、CHANGELOG、迁移前备份、回滚步骤
   - 验收：一次完整发布/回滚演练

## 6. P1/P2 路线

P1（上线后 1–2 个迭代）：

- PostgreSQL/Redis 集成测试
- coverage 基线 + 阈值
- ESLint/Prettier
- 运行时 API 契约测试（OpenAPI 生成物校验已进 CI）
- 登录限流、审计日志
- 依赖/secret 扫描、SBOM
- staging 真实 qBittorrent/Bangumi 闭环
- 媒体孤儿清理
- worker 心跳告警
- 前端 Error Boundary/代码分割
- 数据映射 seed/迁移

P2（成熟度提升）：

- ADR、威胁模型、LICENSE/SECURITY
- axe/跨浏览器/视觉回归
- 压测与容量基线
- 多 worker 外部锁
- 需求 ID 到测试的追踪
- 隐私/版权/下架流程

## 7. 明确未验证与已知边界

未验证：

- 完整生产 Docker Compose 运行、Caddy TLS、`forward_auth` 媒体鉴权（CI 仅覆盖最小本地 smoke 和配置校验）
- 生产 qBittorrent/Bangumi 实网行为
- 多设备/多浏览器放映室同步
- 备份恢复、压测、长时间稳定性
- 当前 API 挂起事件的根因（只观察到现象和手动恢复）

产品边界（不是缺口）：

- 单档 HLS，不做多码率/ABR/按需转码
- 文本字幕转 WebVTT，ASS 特效简化，图形字幕忽略
- 不做弹幕系统
- 私人自托管，不面向公开运营

## 8. 更新规则

- 每次 release 前更新本文件；至少每季度复核一次。
- 每条缺口记录证据、日期、commit；没有实际执行的内容不能标为“已验证”。
- 状态建议使用 `Open` / `In progress` / `Done` / `Accepted risk`，并在变更时附 PR/commit。
- 完成一条缺口时，把验收命令和结果写进对应行，而不是只改状态。
- 与 `AGENTS.md`、`docs/ARCHITECTURE.md`、`docs/REQUIREMENTS.md` 冲突时，先更新那三份文档，再更新本矩阵。
