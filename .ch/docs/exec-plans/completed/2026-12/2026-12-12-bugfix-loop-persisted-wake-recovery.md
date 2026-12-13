# 计划标题

- 日期：2026-12-12
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景

经典 Loop 的主控制器和 waiting batch 只存在于扩展宿主内存。宿主重载或版本切换后，子任务的 CLI 可能已经写入成功 `TaskRunRecord`，但原主循环不再收到完成事件，持久任务仍保留 `running` 和活动子任务，补充需求也无法重新唤醒主循环。现有持久巡检只识别失联且结果未知的 attempt，并且只从已打开的主任务 Tab 构造候选。

## 目标

让持久化的经典 Loop 在宿主内存丢失后能够从任务记录和精确的子任务 `TaskRunRecord` 重建完成结算，自动关闭仍可识别的完成 Tab，并唤醒或重建主任务继续决策。

## 范围

- 扩展经典 Loop 持久巡检候选发现，支持从当前工作区任务存储恢复缺失的主任务 Tab。
- 消费与当前 `classicAttemptId` 严格匹配的成功 `TaskRunRecord`，结算子任务并释放活动 ID。
- 无 waiting batch 时通过统一主循环唤醒入口重建主控制器。
- 增加宿主重建、成功回执和唤醒回归测试。

## 非目标

- 不改变 Loop+ event-driven 调度协议。
- 不把结果未知的 attempt 推断为成功，不修改用户本地任务数据作为排障手段。

## 验收标准

- [x] 宿主重载后，匹配成功回执的经典子任务变为 `completed`，活动 ID 被移除。
- [x] 主任务没有内存 waiting batch 时仍能创建/恢复主 Tab，并进入下一轮决策。
- [x] 没有成功回执的失联 attempt 继续走原有 `blocked` 通知路径。
- [x] 既有自动关页和五分钟巡检回归通过。

## 影响面

- 代码目录：`src/extension.ts`、`src/extensionHost/loopOrchestration.ts`。
- 测试目录：`src/test/extensionHost/loopWaitWatchdog.test.ts`。
- 文档目录：本计划，必要时同步运行事实来源。

## 风险与缓解

- 风险：错误匹配历史回执会误结算新 attempt。
- 缓解：同时校验 task、subtask、`classicAttemptId`、成功状态和启动时间，再通过现有任务更新入口提交结算。

## 验证计划

- 最小相关验证：`npm run build`。
- 单元自测命令：`node --test dist/test/extensionHost/loopWaitWatchdog.test.js`。
- 扩展验证：宿主重载后观察指定 Loop 的任务记录、主循环轮次和子任务 Tab。

## 测试与清单同步

- 单元测试新增/更新：新增持久成功回执恢复用例，保留未知结果用例。
- 单元自测结果：`node --test dist/test/extensionHost/loopWaitWatchdog.test.js` 通过 44 项，`node --test dist/test/extensionHost/extensionHostExtractionContracts.test.js` 通过 15 项。
- 失败处理记录：`npm run build` 受到工作区并行的 Pi CLI 未完成接线影响，报告了 `pi` 缺失等既有范围外 TypeScript 错误。本次修改涉及的 Loop 源文件未出现新增类型错误，定向编译产物测试通过。
- 功能清单：这是现有 Loop 恢复行为的 bug 修复，无新增用户能力，收尾时复核是否需要补充事实描述。
- 相关文档同步：待收尾判断。

## 任务列表

- [completed] 修改持久巡检候选发现和成功回执结算
- [completed] 接入无内存主循环的唤醒重建入口
- [completed] 补回归测试并运行构建与定向单测

## 决策记录

- 2026-12-12：以精确 `TaskRunRecord` 成功终态作为可恢复完成证据，未知终态继续保持阻塞通知语义。

## 当前结论

已实现持久成功回执结算、主任务 Tab 重建、完成子任务标签清理和主循环唤醒。未知结果仍进入原有 blocked 通知路径。
