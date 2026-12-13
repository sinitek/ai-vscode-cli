# 确认普通会话迁移的持久化结果

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/active/2026-12-12-refactor-patch-debt.md`
- 状态：completed
- 负责人：Codex

## 背景与目标

普通消息保存保留失败时的缓存。会话迁移复用该保存入口，导致目标文件落盘失败后仍删除来源并发布成功。修复迁移和历史修复共用的提交顺序。

## 范围与验收

- [x] 严格读取双方历史，复用合并与原子写入，持久化会话索引后才切换会话。
- [x] 写入失败保留来源与映射，调用方继续使用来源。备份未确认时保留来源文件，重试保持消息顺序和去重。
- [x] 覆盖失败、冷读重试和成功。运行相关单测、构建和本体校验。

范围包括普通会话仓库、生命周期、会话检测调用方和相关文档。模型选择与 CLI 终止各由原入口负责。

## 决策与验证

磁盘索引确认目标会话可恢复，VS Code 备份确认后再清理来源。以前一轮合成 ENOSPC 复现为故障基线，使用隔离数据验证消息、索引和备份各自的故障。当前工作区的共享构建和同批改动按原任务分工保留。

## 验证结果

- `npm run build` 通过。
- `node --test --test-reporter=tap dist/test/session/*.test.js dist/test/extensionHost/{promptInteractiveRuntime,promptOneShotRuntime,promptParallelRuntime,dshInteractiveHostWire,dshPluginLiveBoundary,grokCliHostWire,kimiInteractiveHostWire}.test.js dist/test/interactive/grokRunner.test.js` 共 639 项，638 通过，1 项依赖本地 DSH 模型服务的测试跳过。早期两项 DSH 失败先修正了仍返回 void 的夹具，再用新临时目录排除了上次失败留下的会话标记干扰。
- 本体结构校验与 9 项本体测试通过，`git diff --check` 通过。
- 故障回归使用隔离目录、真实文件读写与注入的 rename ENOSPC，备份使用存储替身，冷读使用新控制器和空缓存。真实 VS Code 宿主、Windows/Linux 原生文件系统和多宿主并发未验证。
