<!--
PR 标题必须是 Conventional Commit，例如：
feat(player): add hold-to-boost 2x playback

本仓库使用 Squash and merge，PR 标题会成为合并后的提交标题。
请删除未使用的章节，不要粘贴完整日志或生成文件列表。
-->

## Summary

<!-- 改了什么，为什么改。 -->

## Related

<!-- 相关 issue、设计说明或文档链接；没有可删除本节。 -->

## Scope

- [ ] server
- [ ] web
- [ ] docs
- [ ] CI / tooling

## Verification

- [ ] `cd server && npm run typecheck`
- [ ] `cd server && npm test`
- [ ] `cd server && npm run build`
- [ ] `cd web && npm run typecheck`
- [ ] `cd web && npm run build`
- [ ] `cd server && npm run openapi:check`（API 契约变更时）
- [ ] `cd web && npm run api:check`（生成类型变更时）
- [ ] 数据库迁移/空库验证（schema 变更时）
- [ ] 浏览器检查：桌面 1440 / 移动 390 / 控制台

命令与结果：

```text
（粘贴关键命令和结果，不要粘贴完整日志）
```

未验证：

- <!-- 没有执行的内容写在这里；不要用推测代替结果。 -->

## Risk / rollback

<!-- 风险、兼容性、回滚方式；没有就写 None。 -->

## Screenshots

<!-- UI 变更时提供；无 UI 变更可删除本节。 -->

## Checklist

- [ ] 一个 PR 只包含一个关注点
- [ ] 行为/契约/部署变更已同步更新文档
- [ ] 没有提交 secret、`.env`、token 或 `.agents/state`
- [ ] 新增生产依赖已获得维护者确认
- [ ] 生成文件已通过对应生成命令更新
