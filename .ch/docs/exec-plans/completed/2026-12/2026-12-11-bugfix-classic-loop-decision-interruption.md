# 经典 Loop 补充需求中断与子任务续跑

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-11-bugfix-loop-decision-integrity.md`，共享经典 Loop 决策完整性背景；本计划只处理新补充需求中断和子任务完成续跑边界。
- 状态：completed
- 负责人：Codex
- owner：
- claimed_at：2026-12-11
- handoff_to：

## 背景

经典 Loop 在 JSON 决策生成中收到补充需求时，应立即使当前回复失效并中止本次主调用。子任务完成事件不应中断主调用，但必须确保主任务结束本轮后及时再次决策，避免完成竞态令父任务提前收口。

## 目标

区分需求失效与子任务完成两类唤醒信号。前者中断过期 JSON，后者以待续跑标记保留当前生成结果，并在旧 JSON 试图提前结束任务时立刻续跑。

## 范围

- 在经典 Loop 主调用期间收到补充需求时取消当前活动 runner，丢弃该轮 JSON 并在同一控制循环重新决策。
- 子任务完成时不取消主调用，保证有效的 continue/wait 和独立派发照常应用。
- 若子任务报告与主调用期间交错，阻止过期 completed/blocked 提交，并即时开始下一次 JSON 决策。
- 更新相关单测、提示规则、运行时设计、功能清单、ontology 和 PITFALLS。

## 非目标

- 不改变 Loop+ 的事件驱动验收及用户消息 FIFO。
- 不取消或变更用户显式停止任务的语义。
- 不扩大到一般聊天或其它 CLI 协议。

## 验收标准

- [x] 实际 JSON 生成期间补充需求中止 runner，旧回复不会被读取或应用，随后重新生成。
- [x] runner 尚处准备阶段时新增需求由执行前提示刷新纳入，不错误地取消父任务。
- [x] 子任务完成不会取消正在生成的 JSON。
- [x] 子任务完成与完成/blocked JSON 交错时父任务保持 running，当前调用结束后即时重新决策。
- [x] 独立有效的等待、继续或派发回复仍可应用，晚到报告留待下一轮处理。
- [x] `npm run build`、经典 Loop 定向回归、ontology 校验和相关 ontology 单测通过。

## 影响面

- 代码目录：`src/extensionHost/loopOrchestration.ts`、`src/extension.ts`、`src/test/extensionHost/loopMainDecisionParsing.test.ts`
- 文档目录：Loop 规则、runtime 设计、功能清单、ontology、PITFALLS
- 配置与脚本：无

## 风险与缓解

- 主调用停止回调早于模型协议取消通知结算，且宿主仍可能观察到旧轮终态；以调用级 `invalidated` 标记作为权威门禁并删除旧 JSON 气泡。
- 普通唤醒事件包括容量变化及失联巡检，不应一律使当前决策失效；仅依据已提交且超过报告水位的子任务完成记录为主决策续跑标记。
- 等待中的新需求在模型尚未开始时应采用刷新后的实际提示，不取消父控制器。

## 验证计划

- 最小相关验证：`node --test dist/test/extensionHost/loopMainDecisionParsing.test.js`
- 单元自测命令：`npm run build` 后执行上述 Node 原生测试。
- 扩展验证：ontology validate、ontology unittest、`git diff --check`。

## 测试与清单同步

- 单元测试新增/更新：新增需求主动中断、晚到子任务完成不打断并阻止过期收口的回归。
- 单元自测结果：`npm run build` 退出 0。`loopMainDecisionParsing`、`loopSupplementAppend`、`loopGroupChatCoordinator`、`promptSessionHealth` 共 238/238；interactive、parallel、one-shot、subtask CLI 和 deactivation 回归 258/258；宿主抽取契约及主 runner 控制器 18/18。Ontology validate 通过，ontology unittest 9/9，`git diff --check` 通过。
- 失败处理记录：首次扩大运行时测试曾在配置 prompt rule index 的测试中失败；单测单独复现后确认构建生成的 prompt-rule lock 当时未同步，重新构建后 258/258 通过。一次混合 Node test 命令因新增取消回归 fixture 未模拟真实 prepare hook 而挂起；补齐 `prepareModelPrompt` 后 56/56 通过，最终分组回归均通过。
- 功能清单：已同步。
- 相关文档同步：runtime 设计、ontology、PITFALLS 和 `media/prompt-rules/loop/main.md` 已同步；待完结复核。

## 任务列表

- [completed] 核对经典 Loop 需求写入、runner 取消和子任务完成唤醒路径
- [completed] 实现并测试补充需求中断与子任务完成续跑标记
- [completed] 完成文档同步、构建和收尾校验

## 决策记录

- 2026-12-11：补充需求仅在模型已开始后使当前回复失效；准备阶段已有执行前快照刷新，使用最新输入正常执行。子任务报告不撤销当前主回复，仅在其拟关闭父任务时阻止收口。

## 当前结论

主编排已添加调用失效与待续跑标记。实际调用开始前的快照等待会吸收新需求，进入实际主模型生成后新需求中断当前调用。子任务完成事件只在报告时间戳超过已消费水位时标记续跑，`completed` / `blocked` 结果遇到待续跑标记不会收口，原控制循环因 revision 已变化会立即开始下一轮。源码停止入口保留用户停止默认文案，并支持补充需求使用明确中断说明。

验证证据保存在 `/Users/fangjiawei/work/tmp/20261211/classic-loop-interrupt/`。Node 24/macOS 构建和相关测试均在当前仓库 `dist` 串行执行。测试输出、ontology 校验和 whitespace 结果记录于该目录。未运行全仓 `npm run test:unit`、已安装扩展或 Windows/Linux 原生验证。工作区有大量其它任务的未提交改动，本计划只负责本轮触及的对应文件，没有整理或回退其它工作内容。
