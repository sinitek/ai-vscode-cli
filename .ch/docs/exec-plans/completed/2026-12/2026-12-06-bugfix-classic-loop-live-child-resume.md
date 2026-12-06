# 经典 Loop 恢复活动子任务后交接主任务

- 日期：2026-12-06
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-06
- claim_ttl：本轮
- handoff_to：无

## 背景与目标

指定任务的两次群聊继续请求均已受理，恢复协调器却把仍由当前宿主执行的子任务当作恢复已完成，父任务仍停在 `stopped`，主任务控制器没有接管。修复活动子任务与旧主控制器分离时的恢复交接。

## 范围

- 经典 Loop 恢复协调器及其组合根连接。
- 恢复协调器单元回归测试。
- 恢复设计文档与相关功能清单。

## 非目标

- 不修改 `~/.sinitek_cli` 中的任务、会话、消息或日志。
- 不改 Loop+ 调度快照协议，也不重启用户的真实子任务。

## 验收标准

- 同宿主仍在执行的开放子任务可交给新主控制器等待，不会重复启动。
- 父任务恢复为 `running`，保留活动子任务 ID，清除宿主中断标记。
- 用户主动停止、完成任务、外部未托管运行和原有并发约束保持有效。
- 定向测试、构建、相关运行时测试和 ontology 校验通过。

## 影响面

- 代码：`src/extensionHost/loopModelSwitchResume.ts`、`src/extension.ts`。
- 测试：`src/test/extensionHost/loopModelSwitchResume.test.ts`。
- 文档：Loop 中断恢复设计与功能清单。

## 风险与缓解

- 风险：把仍活跃的 CLI 调用作为新任务再次启动。
- 缓解：只把当前 Loop 编排器持有的子任务纳入恢复批次，借助已有子任务执行去重连接原调用。

## 验证计划

- `npm run build`：通过（本轮代码改动后已运行）。
- `node --test dist/test/extensionHost/loopModelSwitchResume.test.js`：14/14 通过。
- `node --test dist/test/extensionHost/loopCrashRecovery.test.js dist/test/loop/loopGroupChatCoordinator.test.js`：97/97 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过；ontology 单测 9/9 通过。
- `git diff --check`：通过。

## 测试与清单同步

- 单元测试新增：仍在运行的子任务随恢复批次移交给主控制器。
- 功能清单：同步恢复行为。
- 单元自测结果：恢复协调器和继续执行入口相关测试通过。扩大的运行时批次报告 373 项中 372 项通过、1 项取消，停留在与本次改动无关的 Loop+ 新建/派发用例；随后单独复现 `Loop+ codex directly handles initial and supplemental work without child sessions` 在 5 秒测试时限内未结算，以及 `Loop+ attempt target uses the bound sub CLI while the main target stays unchanged` 因 `waitForLoopPlus` 未观察到跨 CLI attempt 而失败。两项走当前工作区原有未提交的 Loop+ 编排/runner 改动，本修复没有修改该路径；保留现场并如实记录，不以此覆盖已通过的恢复定向验证。
- 构建、定向测试、恢复及群聊交接测试、ontology 校验与空白检查结果均通过。未执行已安装扩展宿主验证或真实 CLI 任务验证。

## 任务列表

- [completed] 定向核对指定任务记录和两次继续请求日志。
- [completed] 实现活动子任务恢复交接并补回归测试。
- [completed] 同步事实来源并运行构建和相关测试。

## 决策记录

- 2026-12-06：指定任务记录没有 `schedulingMode` 和 Loop+ 调度快照，宿主按经典 Loop 入口处理。恢复批次只接纳当前宿主编排器实际持有的调用。

## 当前结论

恢复协调器会将当前宿主持有的开放子任务纳入恢复批次，父任务恢复为 `running` 并保留活动 ID，新主控制器通过既有执行去重等待原调用。指定任务记录缺少 `schedulingMode` 与 Loop+ 调度快照，因此当时按经典 Loop 入口续跑；本次没有修改 `~/.sinitek_cli` 数据。定向与相关交接验证通过，另有两项未结算的 Loop+ 新建/派发测试已按范围外当前工作区改动记录。
