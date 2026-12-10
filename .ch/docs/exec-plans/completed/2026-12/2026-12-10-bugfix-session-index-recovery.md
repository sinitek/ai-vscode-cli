# 会话索引损坏时保全会话数据

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：round-3-session-recovery
- claimed_at：2026-12-10
- claim_ttl：本轮 attempt
- handoff_to：主任务

## 背景

会话索引损坏或不可读时，`readSessionFile` 原先返回 `undefined`，调用方无法区分损坏与正常缺失。启动 retention 清理因此可能把有效消息文件当作孤儿删除。

## 目标

区分索引缺失、JSON 损坏、读取失败、结构无效和有效数据。有效 globalState 可用于恢复内存视图。无法确认索引完整性或持久化结果时不得覆盖索引或删除会话消息。

## 范围

- `src/sessionStore.ts`：索引读取分类、结构验证和原子写入结果。
- `src/sessionLifecycle.ts`：安全回退、分歧快照保护、清理提交顺序。
- `src/test/session/sessionStoreCoreCoverage.test.ts`：读取状态分类及健康索引兼容。
- `src/test/session/sessionLifecycleCoreCoverage.test.ts`：回退恢复、损坏索引保护、健康与过期清理回归。
- 本文件：执行记录。

## 非目标

- 不读取或修复真实用户会话文件。
- 不改写共享 `ARCHITECTURE.md`、功能清单、ontology、tech-debt tracker 或公共 runbook，由主任务统一整合。
- 不发布。

## 验收标准

- [x] 缺失、有效、损坏、不可读、结构无效索引状态可区分。
- [x] 有效 globalState 可恢复损坏磁盘索引的内存视图，但损坏索引与消息文件不被无证据覆盖或删除。
- [x] 双副本分歧、读取失败或索引写入失败时跳过有破坏性的 retention 清理。
- [x] 健康索引、空库、历史迁移、合法过期清理和旧 `readSessionFile` 调用保持兼容。
- [x] 定向单测通过，隔离副本构建通过。

## 影响面

- 代码目录：会话 store 与 lifecycle。
- 文档目录：本执行计划。
- 配置与脚本：无。

## 风险与缓解

- 风险：多窗口下磁盘和 globalState 快照可能暂时不同。
- 缓解：加载时仅在内存合并两个有效快照并记录日志；清理时遇到分歧跳过写入和删除。
- 风险：两种持久介质均写入失败。
- 缓解：不执行后续会删除消息的步骤，并记录错误。

## 验证计划

- 最小相关验证：`sessionStoreCoreCoverage.test.ts` 与 `sessionLifecycleCoreCoverage.test.ts`。
- 单元自测命令：隔离副本中执行 `node --test dist/test/session/sessionStoreCoreCoverage.test.js dist/test/session/sessionLifecycleCoreCoverage.test.js`。
- 扩展验证：隔离副本中运行项目 TypeScript build。共享工作区禁止构建，测试不得读真实用户数据。

## 测试与清单同步

- 单元测试新增/更新：索引分类、备份恢复、损坏与无备份保护、healthy index 和 retention 边界。
- 单元自测结果：临时隔离副本构建成功；两个会话定向测试文件共 51 项通过。
- 失败处理记录：一次验证误用了旧临时副本中的测试文件；核对源与副本差异后重新复制当前源码，最终 build 与测试均通过。
- 功能清单：会话保留行为得到可靠性修复，主任务复核是否更新共享清单。
- 相关文档同步：主任务统一核对 ontology。建议更新 `plugin.cli_session` 的恢复/保留规则，说明索引损坏时只采用有效 globalState 做内存回退，并在确认完整索引前不覆盖损坏文件或清理消息。

## 任务列表

- [x] 核对 ontology、CodeGraph 和真实调用链。
- [x] 分类读取结果并保护损坏/分歧索引。
- [x] 补齐回归测试并运行隔离 build 与定向测试。
- [x] 检查 diff 并归档计划。

## 决策记录

- 2026-12-10：当磁盘索引损坏时，即使 globalState 有效也只返回规范化内存快照，不覆盖损坏文件。跨工作区清理对损坏/不可读/结构无效索引跳过全部删除。
- 2026-12-10：清理先持久化规范化索引，只有文件或 globalState 至少一处确认成功才删除过期消息；两个有效副本分歧时清理跳过。

## 当前结论

实现、回归测试和隔离验证已完成。仓库级共享 ontology 与功能清单由主任务统一复核。建议 ontology 的 `plugin.cli_session` 增补索引损坏时仅从经过结构校验的 globalState 回退，并保留损坏文件、暂停消息清理的规则。
