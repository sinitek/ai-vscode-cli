# Loop 与 Loop+ 身份目录及启动恢复

- 日期：2026-12-08
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 背景与目标

身份事务在 ready=false 发布后中断会阻止经典 Loop 和 Loop+ 读写。启动交接抛错还可能仅写日志并留下 running 记录。恢复完整身份索引，保留退役受控身份及普通迁移权威，并使启动失败可见。

## 范围与验收

- [x] 在同一事务锁内从完整普通、历史及登记来源重建未提交目录，保留历史身份。
- [x] 损坏、重复、不可读或未知来源拒绝恢复，活动锁拒绝接管。
- [x] 执行权获取兼容不支持硬链接的文件系统，并保留两种旧宿主锁格式的互斥。
- [x] 经典 Loop 与 Loop+ 启动失败可见，已创建但未执行的自有任务准确结算。
- [x] 故障注入回归、相关单测、build、ontology 校验通过。

## 影响面与风险

共享 task store、identity catalog、宿主所有权和启动入口。重建必须保留 owned 历史占用及 ordinaryMoves，完整读取失败时保留原目录。只修改本任务代码，已有其他模块改动由其原作者维护。临时数据位于 ~/work/tmp/20261208/，真实用户运行数据仅查看指定截图。

## 验证计划

`npm run build` 通过。`node --test dist/test/loop/loopTaskIdentityCatalog.test.js dist/test/loop/loopTaskIdentityLockRecovery.test.js dist/test/loop/loopTaskStore.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/loop/loopOrchestrationOwnership.test.js` 通过，603 项通过、0 失败、0 跳过。身份目录和 Windows 锁兼容路径使用独立子进程/HOME、磁盘提交故障和 `EPERM` 注入；存储恢复同时扫描隔离 HOME 下的真实任务文件。`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；ontology 单测 9 项通过。`git diff --check` 通过。未运行原生 Windows、已安装扩展宿主或真实模型验证，macOS 故障注入不替代这些环境。

## 测试与清单同步

已同步 loop-crash-recovery、PITFALLS、FEATURE_INVENTORY 和 cli-plugin-runtime ontology。

## 决策记录

- 2026-12-08，HEAD f0424590 增加错误反馈和回执，但没有恢复未提交身份目录的协议。工作区七处既有修改不属于本任务。

## 当前结论

实现、文档与约定验证完成。Windows 原生锁行为及 VS Code 图形宿主未在当前 macOS 环境验证。
