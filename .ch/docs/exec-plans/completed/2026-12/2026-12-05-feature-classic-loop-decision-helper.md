# 经典 Loop 主任务决策助手与 JSON 气泡

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-05-feature-classic-loop-batch-reports.md` 已定义每次主调用的汇报快照。

## 目标与范围

经典主模型通过随扩展打包的 `dist/loopMainDecisionHelper.js` 提交决策，收到字段错误后可自行修正。脚本读取一份经典决策并直接输出完整 JSON，保留宿主必需的进度估算字段。宿主复用同一校验逻辑，主会话及群聊使用现有 JSON 树。范围覆盖经典的派发、等待、澄清、阻塞、收尾和恢复入口。Loop+ 的验收协议与回执属于独立流程。

## 验收与风险

- 正确决策在命令行、宿主和界面使用同一份 JSON，包含进度估算、子任务提示或澄清字段，且每份状态模板均通过宿主的严格解析。
- 非法 JSON、超额派发和缺字段得到可操作的中文诊断；协议纠错期间保留同轮汇报快照，不重复提交决策。
- 既有历史消息、兼容输入、停止和补充需求的优先级、完成总结及澄清表单继续可用。
- 执行 Node 构建、真实 helper 子进程、编排定向回归、浏览器气泡验证、打包清单及 ontology 校验。按失败来源定位修复。

## 实施结果

- [completed] 核对经典与 Loop+ 的解析、主会话消息替换、群聊记录和共享 JSON 树。
- [completed] 使用 `dist/loopMainDecisionHelper.js` 作为扩展安装目录内的 helper，并将该入口纳入 VSIX 运行时清单。
- [completed] helper 与宿主共享决策校验。helper 保留严格协议必需的 `progressEstimate`，宿主要求当前回复是完整 JSON，并允许主任务按中文诊断在同轮修正最多三次。
- [completed] 有效主任务 JSON 保留在主气泡和群聊气泡，以共享 JSON 树显示；纠错时只移除无效回复。保留旧消息解析及宿主 `normalizeLoopMainDecision` 的阻塞诊断兼容。
- [completed] 同步产品功能清单、CLI 能力与运行时参考、ontology，并增加 VSIX 必需条目的回归断言。

## 验证

- `npm run build`：通过。
- `node --test dist/test/loop/loopMainDecisionHelper.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/webview/jsonTreeMessageRender.test.js dist/test/loop/loopGroupChatPanel.test.js`：134 项通过，覆盖实际 helper 子进程、每种状态模板经严格宿主解析、无效回复纠错、群聊一次汇总已完成汇报和 JSON 树气泡。
- `node --test dist/test/extensionHost/promptRuleIndex.test.js dist/test/shared/vsixPackaging.test.js`：23 项通过。
- `python3 -m unittest scripts.tests.test_export_vscode_extension`：22 项通过，检查新 helper 文件包含在导出运行时清单。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `git diff --check`：通过。
- Webview 渲染器和布局未改动，因此用共享 JSON 树 DOM 回归验证主消息与群聊气泡，没有另行启动浏览器或 Extension Development Host。
- 单独运行 `node --test dist/test/webview/chatMarkdown.test.js` 时 6/7 项通过。既有 Loop+ 验收反馈用例仍期望“交付与范围”，而当前输出为“实现完整性”；属于 Loop+ 验收反馈，与本功能修改无关，未改动该用例或渲染行为。

## 收尾

构建和本功能定向回归均通过。没有源码格式错误、ontology 结构错误或 helper 打包缺项。经典 Loop 的主会话和群聊继续使用已有 JSON 树渲染，没有独立浏览器布局变更。
