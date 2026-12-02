# Loop+ 管理员阻塞的手动恢复入口

- 日期：2026-12-01
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-01-feature-loop-plus-admin-blocker.md`（依赖阻塞标记与巡检门禁）
- 状态：completed
- 负责人：Codex

## 目标与边界

群聊提交补充需求和原主会话多行输入框执行均可显式恢复；复用已有恢复提交，不改巡检、权限或其他会话的发送行为。

## 验收与验证计划

- [x] 群聊补充需求请求显式续跑；续跑写入成功前保留管理员阻塞标记，忙碌时仍排队。
- [x] 原主会话多行指令随原任务续跑；子会话、其它会话或阻塞状态变化时不解除标记。
- [x] 构建、相关宿主及会话测试、ontology 和空白校验；同步功能清单、设计与操作说明。

## 当前验证

- 首次相关测试发现新多行测试不应断言内部提示词原文，已改为验证持久队列和消息数量。
- `npm run build`：通过。
- `node --test --test-reporter=spec dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopBlocker.test.js dist/test/loop/loopGroupChat.test.js dist/test/session/sessionMessageActions.test.js`：560 项通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过；ontology 单测：9 项通过。
- `npm run validate:whitespace`、`git diff --check`：通过。
