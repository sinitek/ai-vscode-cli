# 人机问答续跑、Loop+ 调用归属与验收提示重构

- 日期：2026-12-08
- 类型：refactor
- 状态：completed
- 负责人：主审协调，三个实现任务各自负责源码及对应测试

## 选题依据与范围

基线为 `c8b1d62b`。对照最近 120 次提交、已有执行计划、CodeGraph 定位和当前源码，选择以下三个可以独立验证的修改理由。

| 方向 | 维护问题 | 改动与边界 |
| --- | --- | --- |
| 人机问答续跑 | `promptInteractiveRuntime`、`promptOneShotRuntime`、`promptParallelRuntime` 各自构造提交消息和续跑提示，并分别实现等待、提交、继续的顺序。一次性运行还支持 OpenCode 最终文本回退。 | 用共享函数描述相同的步骤，保留各运行器对选取回答、拒绝、持久化和清理的所有权。 |
| Loop+ 调用归属 | `loopPlusRuntimeAdapter` 同时负责调度执行和辨认历史 run、用户锚点、助手回答。多个谓词分别比较任务、轮次、角色和 attempt。 | 提取纯匹配规则。保留运行器入口、旧记录的可选 attempt、各角色的时间窗与内容规则，以及原生最终消息的优先级。 |
| Loop+ 主审验收提示 | `loopPlusPromptBuilders` 在 helper、主文本、索引规则、证据及失败提示中重复从队列构造冻结事件映射。 | 每次构建从当前队列生成一份只读视图，交给各输出分支使用。维持独立 helper 入口的惰性成本、冻结顺序、报告前缀及提示协议。 |

已查阅已有验收选序、任务存储和群聊名单重构计划。此次三个方向各有独立写入范围，可从现有产品入口验证。界面设计、CLI 协议、持久化格式及调度策略均沿用现有契约。

## 验收及验证

- [x] 问答路径验证正常提交、拒绝、重复询问和适用的 OpenCode 回退。检查提示文本、消息目标、反馈顺序及原有拒绝处理。运行三个 prompt runtime 和 core/humanInteraction 定向测试。
- [x] 调用归属验证旧版与精确 attempt、错角色/轮次、重复消息 ID、无效或边界时间、用户锚点、原生最终消息及历史续跑。运行 loopPlusAttemptIdentity、loopPlusRuntimeIntegration 定向测试。
- [x] 验收提示验证空批、显式批、旧单事件、报告轮、缺失或重复 ID、后到事件、并行验收和克隆证据。比较 helper JSON 和主提示分支的实际输出，运行 loopPlusPromptBuilders 和 promptRuleIndex 定向测试。
- [x] 三项验收完成后，在合并工作区运行 `npm run build`、全部改动关联套件、`node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 及适用的运行时检查。单独记录维护性、性能及 UX（包含适用性与覆盖限制）。

## 风险与缓解

问答否决的清理顺序和运行记录归属直接影响用户。以现有入口的行为断言约束提取边界，优先复用已有测试夹具。验收提示可能有条件地省略信息，用同一输入对照重构前后生成结果。每项失败独立修正、复验，保留另外两项有效证据。

## 进展与事实来源

三项重构已通过独立验收。问答相关定向测试通过 170 项。调用归属通过 127 项测试，15,000 次基线对照结果一致。验收提示通过 84 项测试，370 组输入的完整文本与 helper JSON 均与基线一致。上述结果来自各实现的隔离构建，整体验收另在共享工作区运行。

### 整体回归

在基线 `c8b1d62b` 所在的共享工作区执行 `npm run build`，退出码为 0。以下 13 个测试文件使用这次构建生成的 dist，394 项全部通过，跳过和取消均为 0。

```sh
node --test \
  dist/test/extensionHost/promptInteractiveRuntime.test.js \
  dist/test/extensionHost/promptOneShotRuntime.test.js \
  dist/test/extensionHost/promptParallelRuntime.test.js \
  dist/test/extensionHost/promptHumanInteraction.test.js \
  dist/test/extensionHost/grokCliHostWire.test.js \
  dist/test/extensionHost/loopPlusAttemptIdentity.test.js \
  dist/test/extensionHost/loopPlusRuntimeIntegration.test.js \
  dist/test/extensionHost/loopPlusPromptBuilders.test.js \
  dist/test/extensionHost/promptRuleIndex.test.js \
  dist/test/core/humanInteraction.test.js \
  dist/test/loop/loopplusclonereviewmainevidence.test.js \
  dist/test/loop/loopPlusDecisionContract.test.js \
  dist/test/webview/humanInteractionOtherChoice.test.js
```

协议入口 `node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 在引用同一 dist 的临时目录执行，9 个场景全部通过。收尾时核对三项重构涉及的 15 个源码和测试文件，均与整体验证副本逐字节一致。同期群聊重启任务随后新增的宿主场景由其独立验证。

### 专项结论

- **维护性。** 问答的等待、提交回显、续跑文本有共享入口，各运行器负责自身的拒绝处理和清理。运行记录与消息用同一身份规则匹配，适配器持有 I/O。验收提示的不同输出路径消费同一请求的只读视图。
- **性能。** 问答增加一层回调组合，沿用原表单等待。终态已有原生交接时，测试确认宿主不会重新扫描历史。24 种提示构建组合都只建立一次冻结映射，后续队列按需派生。此次以调用次数和读取次数验证成本，未测吞吐或端到端延迟。
- **用户体验。** Chromium 加载实际生成的聊天 Webview，在 320×900、1280×900 通过 34 项断言，覆盖等待、提交、拒绝、空值报错、补填恢复、中文控件和键盘操作，两种宽度均无横向溢出。基线和当前页面都缺少部分标签与必填语义关联，Tab 可移出弹窗，关闭后焦点未显式恢复。运行匹配和验收提示没有直接界面入口。

此次验证使用隔离 VS Code 消息桥。真实扩展图形宿主、CLI 或模型端到端、系统通知、Windows/Linux 原生、全仓测试及完整可访问性审计均在覆盖范围以外。用户可见能力和业务规则沿用原有契约，原有事实来源入口继续有效。本次架构导航已同步到 `ARCHITECTURE.md`。三项交付及整体回归均通过独立验收。
