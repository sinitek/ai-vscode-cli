# Loop 与 Loop+ 身份事务锁遗留恢复

- 日期：2026-12-17
- 类型：bugfix
- 关联计划：[经典 Loop 崩溃后从原群聊继续执行](2026-12-16-bugfix-classic-loop-crash-recovery.md) 提供宿主崩溃与隔离验证背景；本计划处理其暴露的身份目录锁遗留问题，二者独立收尾。
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-17
- claim_ttl：本轮
- handoff_to：

## 背景

用户反馈新建 Loop 与 Loop+ 都在任务写入前报 `Loop task identity lock is busy before update commit`。CodeGraph 和当前源码确认两类任务共用 `~/.sinitek_cli/loop-task-identities/transaction.lock`。本机目标锁为空文件且 `lsof` 未发现持有句柄；现有 `recoverExitedLoopTaskLock` 明确保留空锁，因此它会持续阻断新任务。空锁的最初形成原因尚未证实。

## 目标

在不误删活锁、不修改用户现有运行数据的前提下，安全回收可证明无人持有的遗留锁，并确保不具备充分证据时拒绝回收。对真实 Loop 和 Loop+ UI 启动路径增加隔离宿主回归。

## 范围

- `src/loopTaskIdentityLockRecovery.ts` 与身份目录锁调用点。
- `src/test/loop/loopTaskIdentityLockRecovery.test.ts` 及隔离 Extension Host UI 场景。
- 同步锁恢复 runbook、本体规则、必要的测试入口说明。

## 非目标

- 不读取以外的 `~/.sinitek_cli` 用户数据，不删除或改写其中任何文件。
- 不修改任务记录格式、迁移目录或扩大到普通文件锁。
- 不以锁龄、空文件、单一 PID 或“当前没有正在运行的任务”作为唯一回收依据。
- 不执行发布脚本，不连接真实模型或 CLI。

## 验收标准

- [x] 隔离 Extension Host 中，预置 0 字节事务锁后通过真实 UI 发起 Loop 与 Loop+，验证安全自动恢复并观测到任务确实进入本地 DSH 替身。
- [x] 活跃持锁进程、所有权未知、句柄探测失败和远程文件系统上的锁均保留原文件；不支持平台按失败关闭实现。Windows 与 Linux 原生分支未在本机运行。
- [x] 兼容带 owner marker 的旧锁与无 marker 的遗留空锁；单元测试确认并发恢复只提交一次，既有任务存储提交回归通过。
- [x] 定向回归、全量构建与单测，以及 macOS VS Code 1.151.0 隔离宿主验证通过；宿主退出码为 0，进程组自然排空。
- [x] 功能清单、测试基线、运行手册及 ontology 已记录自动回收条件和平台验证边界。

## 影响面

- 代码目录：`src/`、`src/test/`、`scripts/fixtures/`。
- 文档目录：`.ch/docs/runbooks/`、`.ch/docs/ontology/`、`.ch/docs/TESTING.md`。
- 配置与脚本：`scripts/loop_plus_protocol_regression_smoke.cjs`。

## 风险与缓解

- 风险：未识别的旧版宿主仍持有无标记锁时，自动清理会造成并发写入。
- 缓解：只在本机文件系统句柄枚举成功且锁文件身份在持有恢复认领期间保持不变时回收；句柄仍存在、探测异常或远程/不支持文件系统上一律保留。先以隔离文件和实际双进程测试恢复竞态。
- 回滚：回退恢复判断与测试接线，保留现有锁文件格式；不触碰用户目录。

## 验证计划

- 最小相关验证：`npm run build` 和 `dist/test/loop/loopTaskIdentityLockRecovery.test.js`。
- 单元自测命令：构建后运行锁恢复、身份目录及任务持久化相关 Node 测试。
- 扩展验证：使用 `scripts/loop_plus_protocol_regression_smoke.cjs` 的隔离用户目录，在最新安装的 VS Code 中通过可见 UI 操作发起 Loop 与 Loop+，配置本地 DSH JSON-RPC 替身，不访问网络。

## 测试与清单同步

- 单元测试新增/更新：旧空锁、活句柄空锁、已退出 owner marker、未知/不支持句柄探测、恢复并发。
- 单元自测结果：`npm run build` 通过；`npm run test:unit` 通过，6784 项中 6763 项通过、21 项跳过、0 项失败。`node --test dist/test/loop/loopTaskIdentityLockRecovery.test.js` 9/9 通过；并发空锁回收单项额外重复 5 次均通过。Ontology 单测 9/9、ontology `--validate`、`npm run validate:whitespace` 与 `git diff --check` 均通过。
- 失败处理记录：首轮构建发现 Windows 辅助函数漏导入 `path` 且 PowerShell 源字符串未闭合，已修复。首轮并发空锁测试发现恢复认领者通过 `lsof` 枚举自身认领文件时会把并发探测者误判为冲突；改为依赖 `open(..., "wx")` 的排他创建并复核认领文件 inode 后，定向测试及 5 次重复均通过。
- 功能清单：已更新 `FEATURE_INVENTORY.md`，明确事务锁用途、0 字节空锁的自动恢复条件与失败关闭边界。
- 相关文档同步：已更新 `.ch/docs/runbooks/local-development.md`、`.ch/docs/TESTING.md` 和 `.ch/docs/ontology/domains/cli-plugin-runtime.json`。

## 任务列表

- [x] 核对规则、本体和事务锁调用路径，确认两种任务共用同一锁。
- [x] 在隔离 Extension Host 中先复现 Loop 与 Loop+ 的 0 字节锁失败。
- [x] 实现带并发保护的空锁自动恢复，并补单元回归。
- [x] 在最新 VS Code 隔离宿主中验证修复与活锁保留行为。
- [x] 同步规则、runbook、ontology 和测试记录。

## 决策记录

- 2026-12-17：当前用户数据目录保持只读。基线锁为空且本机 `lsof` 未发现持有句柄，尚未证明空锁为何遗留。自动恢复方案必须在句柄探测不确定时失败关闭。
- 2026-12-17：Loop 与 Loop+ 通过同一个身份目录 `transaction.lock` 更新身份映射和任务存储路径；直接删除锁会移除跨进程串行化，可能造成 catalog 丢失贡献、任务目录映射分叉或并发写覆盖。0 字节旧锁只在明确的本机文件系统、句柄查询成功且无持有者，并在排他认领期间确认原 inode 与时间身份未变时自动移除。锁的产生原因仍未知，不据此归因到 VS Code 更新。
- 2026-12-17：在隔离 worktree `33bc5566` 中仅保留原始 `src/loopTaskIdentityLockRecovery.ts`，用同一真实 UI 场景预置 0 字节锁；旧逻辑激活后仍保留锁，40.7 秒内未创建经典 Loop 任务。Extension Development Host 退出码 0、进程组排空，失败发生在预期的新任务创建等待阶段。
- 2026-12-17：macOS VS Code 1.151.0 `darwin/arm64` 实际 UI 场景均发送全新 Loop 提示词，再通过本地 DSH JSON-RPC 替身验证任务调用。预置锁大小为 0，扩展激活后锁已清除；Loop 与 Loop+ 均无宿主/Webview 错误，退出码 0 且进程自然排空。测试使用隔离 HOME、工作台和任务目录，没有连接真实模型。

## 当前结论

已将用户报错定位到共享身份目录遗留的 0 字节 `transaction.lock`；空锁的原始形成原因没有证据归因。隔离真实 UI 对照确认原始锁逻辑无法创建经典 Loop，新逻辑下经典 Loop 与 Loop+ 新任务路径均成功并进入本地 DSH 替身。恢复只在本机文件系统句柄查询证明无人持有且锁身份连续时执行；远程、活跃及检测不确定的锁保留。macOS 原生 Extension Development Host、全量单测、ontology 与文档检查通过；Windows/Linux 原生行为仍需各平台运行验证。
