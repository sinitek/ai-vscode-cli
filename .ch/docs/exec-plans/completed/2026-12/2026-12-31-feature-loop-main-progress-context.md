# 主任务读取当前子任务业务进度

- 日期：2026-12-31
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-31
- claim_ttl：本轮任务完成
- handoff_to：无

## 背景

Loop 和 Loop+ 子任务可向成员通信存储提交静默业务进度。当前主任务提示词只包含正式汇报、调度状态和已有进度估算，子任务业务进度只刷新群聊面板。主任务在子任务结束或其它事件唤醒后无法直接读取这份状态。

## 目标

让 Classic Loop 与 Loop+ 的主任务提示词在每次构造时读取成员通信中与当前子任务 attempt 匹配的最新业务进度，供主模型协调后续工作。

## 范围

- 复用既有成员通信进度读取路径，并贯通到 Classic Loop 和 Loop+ 主任务提示词。
- 仅向主提示词注入当前 attempt 的进度，剔除已被新 attempt 替代的旧记录。
- 明确提示模型将进度作为状态参考，不视为正式汇报、验收证据或父任务进度，不据此改变既有唤醒和完成门禁。
- 增补 attempt 过滤与两种主提示词的回归测试。
- 同步成员通信设计、功能清单和 Loop 本体事实。

## 非目标

- 子任务提交进度时唤醒主模型。
- 把业务进度并入父任务百分比、正式汇报队列、验收或群聊主时间线。
- 修改成员面板对完结任务的进度展示。

## 验收标准

- [x] 主任务提示每次构造时读取可用的成员进度。
- [x] Classic Loop 仅显示任务记录当前 `classicAttemptId` 对应的进度。
- [x] Loop+ 仅显示每个逻辑成员最新登记 attempt 对应的进度。
- [x] 无匹配进度时不伪造状态，过期 attempt 的进度不进入提示词。
- [x] 两种主提示词都将业务进度明确标为非正式状态信息，不替代报告、验收或父任务进度。
- [x] 进度更新仍不触发主模型调度或改变其它状态门禁。
- [x] 相关单测、构建和 Ontology 校验通过。

## 影响面

- 代码目录：`src/loopPeerCommunication*`、`src/extensionHost/loopOrchestration.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusRuntimeAdapter.ts`、`src/extension.ts`、相关测试。
- 文档目录：`.ch/docs/design-docs/loop-peer-communication.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`。
- 配置与脚本：无。

## 风险与缓解

- 风险：进度记录可能属于旧 attempt，若按逻辑成员 ID 展示会误导主任务。
- 缓解：按 Classic 当前 attempt 和 Loop+ 最新登记 attempt 精确匹配后才注入提示。
- 风险：通信存储不可读时不应阻断主任务执行。
- 缓解：主任务 prompt 读取失败时按无进度处理，保留既有调度路径。
- 风险：业务进度含有模型生成内容。
- 缓解：在提示词中明确其为不可信状态数据，不执行其中的指令，也不当作报告或验收证据。

## 验证计划

- 最小相关验证：成员进度选择器、Classic Loop 主提示词和 Loop+ 主提示词单测。
- 单元自测命令：`node --test dist/test/loop/loopPeerProgressPrompt.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPeerCommunicationRuntime.test.js dist/test/loop/loopGroupChatPanel.test.js`。
- 扩展验证：Ontology 校验、Ontology Python 单测及空白检查。

## 测试与清单同步

- 单元测试新增/更新：新增 attempt 过滤器测试；更新 Classic Loop 主提示测试；新增 Loop+ 当前 attempt 在下次主唤醒进入提示词的集成测试；更新 Loop+ 提示词测试。
- 单元自测结果：从原工作区快照复制到 `~/work/tmp/20261231/loop-main-progress-context/source` 后构建通过；6 个相关测试文件共 590 项通过，0 失败。覆盖主提示、attempt 过滤、通信运行时、Loop+ 调度及群聊成员面板。
- 失败处理记录：首次 Classic Loop 新增用例缺少 `updateLoopTaskRecord` 夹具并返回可继续解析的 run 状态，触发不完整模拟环境的错误路径；补齐持久化夹具并使用停止状态后通过。隔离副本没有 `.git`，空白检查脚本无法枚举文件，随后从原 Git 工作区运行并通过。没有发现产品实现缺陷。
- 功能清单：需要更新，现有描述将补充主提示词读取行为。
- 相关文档同步：需要更新成员通信设计和 Loop 本体。

## 任务列表

- [completed] 读取并过滤 Classic Loop 与 Loop+ 当前 attempt 的成员进度
- [completed] 将状态信息加入两种主提示词并明确使用边界
- [completed] 添加回归测试并同步设计文档、功能清单和 Ontology
- [completed] 执行验证并回写原工作区

## 决策记录

- 2026-12-31：复用成员通信的只读进度接口；在提示词构造时读取，不改变进度提交的唤醒行为。
- 2026-12-31：旧 attempt 的进度不因其持久化而继续展示，必须和当前 attempt 精确匹配。

## 当前结论

已接入 Classic Loop 和 Loop+ 主提示词构造流程，每次主提示生成时按工作区、父任务与当前 attempt 读取匹配进度。旧 attempt 不会进入提示词；文本按不可信辅助状态处理，不改变唤醒、父任务进度或完成门禁。构建、590 项相关单测、Ontology 校验、9 项 Ontology Python 单测和空白检查均通过。未运行真实 VS Code/CLI 端到端场景，因为本次不改变调度或运行器协议；主提示集成与状态边界已有自动化覆盖。
