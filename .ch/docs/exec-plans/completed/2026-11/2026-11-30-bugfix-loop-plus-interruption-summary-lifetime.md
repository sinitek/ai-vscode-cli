# Loop+ 续跑后的中断说明

- 日期：2026-11-30
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`2026-11-30-feature-loop-plus-durable-wake.md` 提供宿主失联标记与巡检恢复入口。

## 目标与范围

历史任务可同时保存上一次熔断说明和较新的宿主中断标记。群聊应按本次中断的原因显示，成功恢复运行后应结束上一段中断说明的生命周期。验证覆盖普通 Loop+ 的手动继续、带补充需求的继续、用户停止和巡检恢复。

## 验收与验证

- [x] 用合成记录复现历史摘要遮蔽宿主中断，以及显式续跑保留旧摘要。
- [x] 按同一父任务、逻辑子任务和派发编号核对从准入拒绝到后续验收通过的记录。
- [x] 运行相关回归、构建及隔离宿主模拟。
- [x] 验证另一窗口仍持有执行权、记录不可读和父记录版本变化时的对账行为。

## 实施与验证结果

恢复运行的状态提交清除上一段中断说明。显式继续和带补充要求的继续覆盖旧版已标为运行的记录。协议恢复先提取所需上下文。群聊按结构化宿主中断显示本次原因。跨窗口展示只读核对执行权，中断写入使用判定失联时观察到的文件与版本。

- `npm run build` 通过。新增回归复现了旧说明跨续跑残留、历史熔断遮蔽宿主中断以及另一窗口持有运行任务时的错误展示。八项定向检查通过。
- 十五个 Node 测试文件执行 682 项，681 项通过，跳过 0 项。身份目录测试确认读锁竞争返回 `identity-lock-present`，并保留损坏和缺失目录的独立断言。唯一失败项来自 `promptExecutionShared.test.ts` 的并发设置源码断言。该断言按第一个 `});` 截取构造器，在嵌套回调处提前结束。实际配置接线存在，已安装版本也有相同的代码顺序。
- Chromium 群聊测试通过 14 项。本机通过 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_PATH` 指定已有测试依赖运行 `node --test scripts/loop_plus_continue_refresh_smoke.cjs`。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-restart --scenario=group-watchdog-crash` 在隔离的 macOS VS Code 宿主中两项均通过。崩溃重启后首个巡检耗时 181853 毫秒，两个原派发进入待验收，原主会话启动一次，群聊中止来源为 `group-chat`。手动继续场景也确认复用原会话且只启动一次。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。功能清单、崩溃恢复设计及本机排查手册已同步。
