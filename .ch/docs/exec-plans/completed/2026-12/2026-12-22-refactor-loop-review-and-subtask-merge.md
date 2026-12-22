# Loop 并行验收与子任务合并重构

- 日期：2026-12-22
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Codex 主审

## 背景

按变更频次、规则耦合和可独立验证性筛选。最近 100 次提交中，src/extension.ts、src/extensionHost/loopPlusOrchestration.ts 和 src/loopTaskStore.ts 分别出现 45、32 和 24 次。三个文件中可分别定位到跨 CLI 的路由差异、跨阶段共享的重试次数、跨版本写回的冲突处理。群聊面板也改动频繁，布局和交互联动的验证成本更高。DSH 与 Kimi 的相似代码已有 ACP 共享组件，进一步合并的收益证据较弱。

## 目标

让每条规则有明确归属和独立测试，保持已有调用契约及行为。每项须能说明减少了哪种维护成本，若核实后无法获益则记录依据并放弃该项。

## 范围

- R1 拆出扩展入口中 Codex、Grok、Pi 的主审路由与绑定刷新策略，复用现有主会话身份校验。
- R2 将 prepareParallelReview 中四阶段共享的绑定探测与重试策略封装到本批次对象。
- R3 将经典 Loop 子任务来源快照及并发合并策略隔离到无文件读写的模块。

## 非目标

不改变调度协议、持久化格式、权限、CLI 支持范围、页面、文案、版本和依赖。保留其他工作区变更。

## 验收标准

- [x] R1 扩展入口以装配为主，三个 CLI 的有效路由可用，等待后过期的身份按原诊断拒绝。
- [x] R2 准入、启动、fork、确认合计至多重试一次，取消、失效和诊断归属与当前一致。
- [x] R3 并发成功、元数据晚到、同 ID 新一轮、无来源副本和活动集合保持原语义，Loop+ 及受保护更新沿原路径。
- [x] 三项均有针对性测试和维护成本对照，整体回归后完成可维护性、性能与用户体验适用性审查。

## 影响面

涉及 src/extension.ts、src/extensionHost/、src/loopTaskStore.ts、经典子任务合并模块和对应 src/test/。已同步 ARCHITECTURE.md 和本体引用。回归期间补齐 promptSessionHealth.test.ts 的工作区规则依赖，并在 scripts/verify_codex_runner_unload.js 中隔离验证目录。

## 风险与缓解

通过实时读取避免持有失效绑定。用批次内共享状态防止并发重复重试。用同一个私有 Symbol 维护读取与合并间的来源，避免旧结果覆盖新派发。对照原路径检查 I/O、快照复制、取消和计时器生命周期。

## 验证计划

- 子任务按 .ch/docs/TESTING.md 执行 npm run build 和各自最小相关 node --test，记录并发干扰并复验。
- 合并核验运行 npm run build，再运行 node --test dist/test/extensionHost/loopPlusReviewRoutes.test.js dist/test/extensionHost/loopPlusMainReviewBinding.test.js dist/test/extensionHost/loopPlusReviewPermit.test.js dist/test/extensionHost/loopplusclonereviewproductionwiring.test.js dist/test/extensionHost/loopPlusReviewProbe.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/loop/loopTaskSubtaskArrayMerge.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js。
- 依据最终影响面补充 npm run verify:loop-plus、相关存储与宿主用例和 git diff --check。查明失败类型并复验。核验公开行为和页面路径是否变化，对没有适用界面的检查写清原因。

## 首次整体回归结果

隔离副本执行 npm run build 及上述 10 份定向测试，407 项通过。npm run verify:loop-plus 退出 1，83 个必要测试文件中 2388 项通过、15 项失败、零跳过。在 HEAD 上复现相同的 15 项失败，指向 promptSessionHealth 夹具缺少 appendWorkspaceWriteRule。三轮 pool 交接单独通过，公共 runner 在分离临时目录并使用无点号路径后单独通过。需核对并修正夹具，复验最小范围和整体命令。

会话健康夹具复验已通过。测试上下文接入真实 appendWorkspaceWriteRule，并补齐工作区设置和路径。执行 npm run build 和 node --test dist/test/extensionHost/promptSessionHealth.test.js dist/test/core/worktreeTaskRule.test.js，27 项会话健康和 6 项工作区规则测试全部通过，无跳过。目标文件 git diff --check 通过。

公共 runner 单项复验通过。scripts/verify_codex_runner_unload.js 将工作区、配置与临时目录放在同一短根目录下的独立子目录。npm run build 和 node scripts/verify_codex_runner_unload.js --live --report <临时报告路径> 均退出 0，69 项相关测试通过。成功与失败对照均检查了资源清理。原脚本在无点路径也能运行，Codex 0.178.0 对含点的外层物理路径仍会出现信任参数解析错误。统一复验使用短且无点号的临时路径。

## 修复后统一复验

macOS 本机的隔离副本与工作区 11 份指定文件逐字节一致。npm run build 成功。上述十份组合测试 407/407 通过，另跑会话健康与工作区写入规则两份测试，分别 27/27、6/6 通过，覆盖前次失败的 15 项。

npm run verify:loop-plus -- --report <临时报告路径> 退出 0，passed=true。83 份必要测试 2403/2403 通过，失败、取消、跳过和 TODO 均为 0。默认三轮 pool 及公共 runner 交接均确认原进程退出后恢复同一会话，另一会话保留，进程、stdio 和临时目录均已清理。用例集合有重叠，计数独立列示。

验证使用本机 Codex 与模拟模型服务。报告标记 fullyVerified=false，未覆盖真实模型、已安装的 VS Code 扩展及其它平台。

## 测试与清单同步

- 单元测试新增/更新：按各方向覆盖成功、边界及拒绝路径。
- 单元自测结果：R1 在独立工作树与包含并行改动的源码副本执行 npm run build 及 node --test dist/test/extensionHost/loopPlusReviewRoutes.test.js dist/test/extensionHost/loopPlusMainReviewBinding.test.js dist/test/extensionHost/loopPlusReviewPermit.test.js dist/test/extensionHost/loopplusclonereviewproductionwiring.test.js，四份套件各轮 40 项通过。
- 单元自测结果：R3 独立工作树执行 npm run build 及 node --test dist/test/loop/loopTaskSubtaskArrayMerge.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/extensionHost/loopCrashRecovery.test.js，129 项通过，无失败或跳过。
- 单元自测结果：R2 独立工作树执行 npm run build 及 node --test dist/test/extensionHost/loopPlusReviewProbe.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js，109 项通过。
- 失败处理记录：R2 新增测试的夹具类型和并发时序已修正，重跑通过。R3 新增夹具的 progressCredited 类型和序列化预期中的 writeFiles 默认值已更正，重跑通过。
- 功能清单：三项均为内部职责调整，现有用户可见行为与验收标准未变，无需更新。
- 相关文档同步：已更新 ARCHITECTURE.md、.ch/docs/runbooks/PITFALLS.md 和 .ch/docs/ontology/domains/cli-plugin-runtime.json。运行 python3 .agents/skills/ontology/scripts/search_ontology.py --validate、python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py' 和 git diff --check 均通过。本体单测 9 项通过，另核对了 9 处文档链接和 17 个 TypeScript 声明。

## 任务列表

- [x] 核对架构、热点、调用关系和已有用例，圈定三个边界。
- [x] 完成 R3 实现、局部自测及复核。
- [x] 完成 R2 实现、局部自测及复核。
- [x] 完成 R1 实现、局部自测及复核。
- [x] 同步架构与事实来源，核对文档和本体校验结果。
- [x] 修正 promptSessionHealth 夹具并复跑相关测试。
- [x] 核对公共 runner 临时目录隔离，直接运行交接验证并检查清理。
- [x] 核对修复后的统一回归结果与实际覆盖范围。
- [x] 核对专项结论并归档。

## 决策记录

- 2026-12-22 以真实分支和可观察契约为拆分边界。R1 负责单次校验，R2 负责何时再试，R3 负责经典任务并发写回。三者沿用现有接口，可独立实施。

## 专项审查

- 可维护性通过。R1 将 Codex、Grok、Pi 的绑定刷新和校验放到 loopPlusReviewRoutes.ts 的路由策略中，扩展入口负责提供实时依赖。R2 用 createLoopPlusReviewProbe 管理每个批次的重试和诊断，编排层保留执行顺序。R3 由 classicLoopSubtaskMerge.ts 比较来源快照、当前记录和本次修改，存储层保留事务与绕行条件。三个模块均有直接测试，维护者可以分别定位路由差异、重试规则和写回冲突。
- 性能审查通过。路由校验结束会移除取消监听。同一批次所有阶段和并发槽合用一次额外重试，最多等待 1000 毫秒再探测。合并沿用已有快照和遍历，未新增文件读写、全量复制或扫描。代码与并发用例未显示新增阻塞或无界积累，未做性能基准测试。
- 用户体验的界面项不适用。本次未改 Webview、控件、文案和可见状态，未实测视觉、信息层级、空态、加载、禁用、键盘焦点或窄屏布局。相关行为用例验证了取消和绑定过期后停止探测、失败原因反馈和回退，交接验证覆盖会话恢复及另一会话继续运行。

本次执行 Loop+ 必要测试与上述定向用例，未覆盖全仓库测试。

## 当前结论

三项重构均通过独立验收，文档及本体引用已同步。首次整体回归发现的两处验证问题已处理，修复后统一复验通过。验收覆盖 R1 至 R3 及两处验证修复，已完成归档。
