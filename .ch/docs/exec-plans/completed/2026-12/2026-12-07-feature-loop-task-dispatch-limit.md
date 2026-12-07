# Loop 任务派发上限

- 日期：2026-12-07
- 类型：feature
- 状态：completed
- 负责人：本次 Loop+ runtime attempt
- 关联计划：无；群聊渲染与旧工作区控件由其它子任务交付。

## 目标与范围
父任务可选覆盖 1–30，缺省继承当前全局并回落默认。覆盖任务存储、设置宿主、共享群聊契约、两种 Loop 提示/解析/提交/继续与生产补位；不修改验收批次/reviewer 规则，不复制旧工作区值。

## 验收与验证
构建并测试任务隔离、全局继承、1/21/30、非法值、重载、运行中抬高/调低、冻结验收复核及并发写保护。使用正式生产模块入口配模拟 CLI。npm run build；相关 node --test。最终结果写入指定 attempt 报告。

## 风险与缓解
现有并发修改只局部合并；只 patch dispatchLimit，使用既有任务存储保护；调度通知不创建控制器、不解除停止。全局原 1–20 归一化与任务 1–30 分开。

## 当前阶段
实现及回归验证完成；npm run build 通过，19 个相关测试文件共 941 项通过（0 失败、0 跳过），git diff --check 通过。ontology 校验与 9 项单测通过。同步功能清单、调度事实源与 ontology；无额外长期事件记忆。正式生产模块采用模拟 CLI 验证，未启动真实 VS Code Extension Development Host 或真实 AI CLI；界面渲染与旧工作区控件由其它任务负责。完整命令和证据见 /Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796607430423_b614969f4925f/subtasks/round-33-task-dispatch-limit-runtime.md。

## 实施与验证记录

- 新增独立 `src/loopDispatchLimit.ts` 避免任务 mapper 引入决策解析器的循环依赖；全局 1–20 与任务严格 1–30 分别归一化。
- `LoopTaskRecord.dispatchLimit` 可选，mapper 兼容旧记录；群聊仅 patch 该字段，复用现有存储并发保护。
- 生产依赖按 taskId 读取最新任务；经典协议纠错也刷新容量，Loop+ 当前控制器可即时补位，停止任务不被恢复。
- 扩展修改 `loopPlusDecisionHelper.ts`，使实际 Node helper 也接受 21–30；验收/reviewer 数量规则不变。
- 实际测试命令：`TMPDIR=/Users/fangjiawei/work/tmp/20261207/dispatch-limit node --test` 后跟 attempt 报告列出的 19 个 dist/test 文件；结果 941/941。
- 新夹具最初遗漏经典子任务权重与 finish 状态，补齐后通过；旧工作区行为断言更新为退役契约；初版模块初始化循环通过独立模块消除。未改变既有测试有效业务约束。
