# 贡献指南

EasyBangumi 是一个私人自托管的追番、下载、转码和同步放映项目。欢迎提交 bug
修复、文档改进和小范围功能；提交前请先确认改动在当前项目边界内。

## 先读这些

- [README.md](./README.md) — 功能、启动方式和演示模式
- [docs/REQUIREMENTS.md](./docs/REQUIREMENTS.md) — 产品边界
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — API、Worker、数据模型和部署
- [AGENTS.md](./AGENTS.md) — 自动化 agent 的仓库规则

## 本地开发

要求 Node.js **22.22+**（推荐 Node 22 LTS 或 24 LTS）和 npm。

### Web

```sh
npm ci          # 仓库根目录安装 workspace 依赖
cd web
npm run dev
```

常用检查：

```sh
npm run typecheck
npm run build
npm run api:check   # 修改 API 契约或生成类型后
```

### Server

需要 PostgreSQL 16、Redis 7；完整媒体链路还需要 qBittorrent、ffmpeg 和
ffprobe。只跑单元测试不需要这些服务。

```sh
npm ci          # 仓库根目录安装 workspace 依赖
cd server
cp .env.example .env
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run dev
```

常用检查：

```sh
npm run lint            # 仓库根目录；eslint . --max-warnings=0
npm run format:check    # 仓库根目录；prettier . --check
npm run typecheck
npm test
npm run build
npm run openapi:check   # 修改 controller / DTO / contract 后
```

完整环境说明见 [server/README.md](./server/README.md)。

## 分支与提交

`main` 是稳定分支，只能通过 Pull Request 合入。建议使用短生命周期分支：

```text
feat/<slug>
fix/<slug>
docs/<slug>
ci/<slug>
refactor/<slug>
```

提交信息使用 Conventional Commits：

```text
<type>(<scope>): <summary>

<body>
```

可用类型：`feat`、`fix`、`docs`、`test`、`refactor`、`perf`、`build`、`ci`、
`chore`。标题使用祈使语气，不超过 72 个字符；正文解释“为什么”，不要写 AI
过程叙述、批量日志或生成文件清单。

一个 PR 只解决一个问题。较大的功能或重构先开 issue 或在 `docs/` 写设计说明，
确认方向后再提交代码。

## Issue

Larger features, refactors, or implementation phases that freeze a contract must start with an issue using
[.github/ISSUE_TEMPLATE/implementation-phase.md](./.github/ISSUE_TEMPLATE/implementation-phase.md).

- Each implementation issue is a phase contract: state the goal, referenced `docs/` sections, scope/non-goals, dependencies and blockers, acceptance criteria/test matrix, and unverified boundaries.
- The normative source of truth is `docs/REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, and `docs/engineering/gaps.md`; do not duplicate full docs in the issue—freeze only this phase's boundary and acceptance.
- If scope, acceptance criteria, or dependencies change after freeze, explain why in the issue first and update the matching docs.
- Track multi-phase work in a GitHub Project; reference prerequisite issues in phase order and in PR descriptions.

## Pull Request

PR 标题必须是一个 Conventional Commit 标题，因为仓库使用 **Squash and merge**，
PR 标题会成为合并后的提交标题。

PR 描述使用 [.github/pull_request_template.md](./.github/pull_request_template.md)，
至少包含：

- 改了什么、为什么改
- 影响范围
- 实际运行的验证命令和结果
- 没有验证的内容
- 风险/回滚方式
- UI 改动的截图

不要粘贴完整日志、生成文件列表或无关的提交历史。

### 合并要求

- `main` 只接受通过 PR 的改动
- 必须通过：
  - `Server / contract, typecheck, test, build`
  - `Web / generated types, typecheck, build`
- 分支必须基于最新 `main`
- 只允许 Squash and merge；合并后删除分支
- 禁止 force push 和删除 `main`

单人项目不要求额外 approval；PR 作者在 CI 通过后可以自行合并。当前仓库
只允许 squash merge，以保持 `main` 线性历史。

## 验证矩阵

只写“测试通过”不够；请在 PR 中写清命令和结果。

| 改动           | 最低验证                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------ |
| Server 代码    | `cd server && npm run typecheck && npm test && npm run build`                              |
| Web 代码       | `cd web && npm run typecheck && npm test && npm run build`                                 |
| 任意代码改动   | 仓库根目录 `npm run lint && npm run format:check`                                          |
| API 契约 / DTO | `cd server && npm run openapi:check`；`cd web && npm run api:check`                        |
| 数据库 schema  | `cd server && npm run prisma:validate`；在空库执行 `npm run prisma:deploy`；确认迁移可重复 |
| 迁移漂移       | `cd server && npm run prisma:diff`                                                         |
| 播放 / 媒体    | 浏览器实际播放；HLS/直连请求返回 200；Range 返回 206                                       |
| UI             | 桌面 1440、移动 390；检查控制台和资源加载                                                  |
| 文档           | 链接有效；行为、契约、部署变更同步更新对应文档                                             |

无法执行的项目请明确写“未验证”，不要用推测代替结果。

## 代码风格

- TypeScript strict；避免 `any`、不安全断言和 `@ts-ignore`
- 复用现有 React、CSS、design token 和响应式约定，不引入第二套样式系统
- 保留语义元素、键盘操作、可见焦点和 reduced-motion 行为
- 不在前端引入 `dangerouslySetInnerHTML` 或动态代码执行
- 不在后端做 shell 字符串插值；外部 URL、RSS、磁力、聊天内容都视为不可信
- 提交前在仓库根目录运行 `npm run lint` 和 `npm run format:check`
- 不提交 secret、token、`.env`、媒体文件或 `.agents/state`

## 文档

行为、API 契约、数据形状、部署或运维变更必须同步更新 `docs/`。常用位置：

- `docs/ARCHITECTURE.md` — 系统设计、API、部署
- `docs/parser-engine.md` — 解析、匹配、集数偏移
- `docs/frontend-api.md` — 前端 API 接入和限制
- `docs/engineering/` — 工程缺口和 CI 路线
- `docs/api/` — OpenAPI 生成契约

生成文件 `docs/api/openapi.yaml` 和 `web/src/api/schema.d.ts` 不要手改；修改
`server/contract/` 后运行生成命令并提交结果。

## 安全

- 安全问题不要开公开 issue；请私下联系维护者，或在 GitHub 仓库启用私密漏洞报告后使用该入口。
- 不记录密码、token、完整磁力链接或 qBittorrent 凭据。
- 新增外部请求时校验 scheme、host 和重定向，避免 SSRF。
- 生产依赖变更需要维护者确认。

## Agent / 自动化贡献

自动化 agent 还必须遵守 [AGENTS.md](./AGENTS.md)：

- 非文档提交先经过独立 `commit-reviewer`，再重试同一提交命令
- 不修改 `.agents/state/`，不伪造或绕过 review verdict
- 文档提交可以走文档豁免；`.github/**`、`scripts/**` 不在豁免范围
- PR 描述同样需要写验证结果和未验证项

## 许可

仓库目前尚未添加 LICENSE 文件。在许可证明确前，请不要假设本仓库内容可以对外分发、
再许可或用于其他项目的发布；如有疑问请先联系维护者。
