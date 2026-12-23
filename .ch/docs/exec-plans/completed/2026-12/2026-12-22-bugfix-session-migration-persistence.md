# 普通会话迁移持久化

- 日期：2026-12-22
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 背景与目标

普通会话提取原生 ID 后，迁移借用尽力保存端口。目标写入失败时，迁移仍可能删除来源。改用可检查的磁盘提交，保留可从旧索引恢复的来源。

## 范围与验收

- [x] 目标历史原子写入并确认当前工作区磁盘索引后切换标签和运行引用。
- [x] 源和目标不可读时保留来源。备份失败或工作区变化时保留可恢复资料。
- [x] 重启或部分成功后可重试，保留去重、顺序、元数据、旧格式与永久裁剪标记。
- [x] 隔离故障注入、相关单测、构建、设计、功能清单和 ontology 校验通过。

## 影响面与风险

会话仓储、索引 gateway、迁移服务和 ID 接管端口。普通尽力保存契约继续适用。主要风险是磁盘与备份时序、重新加载时依然引用来源、旧消息缺 ID、不同工作区同名会话。

## 任务列表

- [x] 核对调用链、历史实现和规则。
- [x] 实现并同步设计和恢复规则。
- [x] 执行故障注入、构建、验证和回写。

## 验证与范围

- `npm run build` 通过。
- 隔离模拟 HOME 和 TMPDIR 执行 `node --require <隔离脚本> --test dist/test/session/*.test.js dist/test/extensionHost/{dshInteractiveHostWire,dshPluginLiveBoundary,grokCliHostWire,kimiInteractiveHostWire,loopMainDecisionMessageIdentity,promptInteractiveRuntime,promptOneShotRuntime,promptParallelRuntime}.test.js dist/test/interactive/grokRunner.test.js`，689 项通过，0 失败，1 项真实 DSH 服务测试按隔离约束跳过。
- 覆盖源和目标损坏或不可读、目标与磁盘索引写入故障、备份写入故障、缓存乐观更新后备份失败、工作区切换、保留期清理交错、冷重启后去重重试、正常接管、旧消息和 Claude 永久裁剪。
- 故障分流：初次构建发现 gateway 状态字面量实现错误，已修复。初次扩大回归的构建目录软链影响规则索引测试，改用带实际规则文件的隔离目录。新增交互测试初次误接 runner 替身，已接到测试工厂的回调后验证通过。
- ontology 结构校验与 `git diff --check` 通过。同步了消息仓储设计、功能清单和开发运行手册。可复用的故障诊断写入开发手册。
- 本轮使用 macOS 隔离模拟数据。多进程同时写相同记录、系统断电、真实 VS Code 和原生 CLI、Windows 或 Linux 实机均未验证。
