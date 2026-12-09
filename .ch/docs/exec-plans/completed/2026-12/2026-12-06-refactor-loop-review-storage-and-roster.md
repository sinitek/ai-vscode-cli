# Loop 验收选序、任务记录读取与群聊成员展示重构

- 日期：2026-12-06
- 类型：refactor
- 状态：completed
- 关联计划：无

## 交付结果

- Loop+ 验收选择规则抽离到 `src/loopPlusReviewSelection.ts`，调度器继续拥有队列提交、冻结、恢复及状态变更。
- Loop 任务记录映射和校验抽离到 `src/loopTaskRecordMapper.ts`，文件定位、迁移及 I/O 保留在 `src/loopTaskStore.ts`。
- 经典 Loop 与 Loop+ 群聊成员状态使用统一展示映射，初次渲染和增量刷新沿用相同状态来源；任务及调度数据保持只读。

## 验证结果

- `npm run build`：通过。
- 与计划相关的调度、存储和群聊展示回归：575 项通过，0 项失败、跳过或取消。

```sh
node --test \
  dist/test/loop/loopPlusScheduler.test.js \
  dist/test/loop/loopPlusSchedulerDependencies.test.js \
  dist/test/loop/loopTaskStore.test.js \
  dist/test/loop/loopTaskStorePersistence.test.js \
  dist/test/loop/loopTaskStoreCoreCoverage.test.js \
  dist/test/loop/loopGroupChatPanel.test.js \
  dist/test/loop/loopPlusGroupChatPanel.test.js \
  dist/test/extensionHost/loopWaitWatchdog.test.js \
  dist/test/extensionHost/subtaskCliExecution.test.js \
  dist/test/extensionHost/loopMainDecisionParsing.test.js
```

群聊 Chromium smoke 未运行：执行 `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 时，环境缺少 `playwright` 模块（`MODULE_NOT_FOUND`）。本次 Node 构建与定向回归通过；未取得该浏览器入口的视觉和键盘交互证据，也未执行 Windows/Linux 原生验证或全仓单测。
