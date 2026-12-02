# Loop+ 按子任务交付验收反馈

- 日期：2026-11-30
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

批量验收只有逐事件结论，基础和附加检查却共用批次证据；同 ID 返工又将长派发正文作为新的执行指令。目标是让每个子任务拿到本轮自己的审查表、失败原因、修复建议和复验方法。

## 范围与验收

- 保留批量验收、会话复用、并行调度和完成门禁。单事件旧格式可兼容，不把旧批次公共证据硬分给各成员。
- 每个被验收的 attempt 独立关联自己的表格（含选中的附加检查）；群聊仍可按成员定位。失败由宿主自动使用个人报告续接相兼容的原会话返工，独立任务不继承。旧任务没有独立报告文件时，使用本事件已保存证据补建；没有可信证据时明确缺失并保留子任务上下文。
- 已有旧版同 ID 排队返工可凭 `continueFromSubtaskId` 自续接标记回溯最近失败事件；最新失败若有旧版 `noRepairReason` 则保留免返工，不复活无活动修复的历史失败。
- 不重写已有运行记录、不发布扩展，不改变经典 Loop。

## 风险与验证计划

协议、提示索引、决策 helper、群聊反馈和补派必须使用同一事件归属。回归覆盖批内不同结论、缺项/串项、撤销、收尾和失败后重新派发。运行最小相关 Node 测试、构建、ontology 校验和群聊验证；同步功能清单和调度设计。失败按测试规约分流。

## 进展

- 已实现逐事件验收证据、个人表格、失败自动派修与恢复交接，并补上缺失独立文件和旧版已排队返工的兼容回溯。
- 旧版已排队修复仅凭同 ID 的 `continueFromSubtaskId` 自续接标记回溯最近失败；最新失败含 `noRepairReason` 时停止回溯，不重派已结束的历史失败。缺报告文件则用事件证据补建单表；无可信逐项证据时明确标注缺失，不转交同批其他子任务内容。
- 新会话获得原子任务指令和个人报告，兼容会话只收到精简个人报告；复验失败关联新 attempt 并使用最新报告。

## 验证结果

- `npm run build`：通过。
- `node --test --test-name-pattern='旧版 Loop\\+|failed acceptance automatically repairs|accept repairs the original member' dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/loop/loopPlusScheduler.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/core/loopPlusAcceptancePlan.test.js`：10/10 通过。
- `node --test --test-name-pattern='legacy repair' dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`：2/2 通过，覆盖兼容会话和缺少会话时上下文回退。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `git diff --check`：通过。未运行完整 Loop+ 套件或真实 CLI/VS Code E2E；其余平台及真实会话行为未在本轮验证。
