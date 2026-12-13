# 配置模型、任务摘要和 Loop+ 决策示例重构

- 日期：2026-12-14
- 类型：refactor
- 关联计划：无实施依赖。`.ch/docs/exec-plans/active/2026-12-10-feature-loop-plus-review-toggle.md` 涉及相关调度契约，本计划以当前代码中的契约为基线。
- 状态：completed
- 负责人：Loop+ 主审与子任务

## 背景与目标

用户委托独立选择最多三个有维护收益的方向。当前三个独立边界分别存在重复的发布流程、两处必须同步维护的 CLI 分支，以及集中构造八种状态并重复构造验收证据的示例生成逻辑。

## 范围与验收标准

- [x] R1 配置模型刷新。用类型化策略为 CLI 定义取数、失败映射和发布行为，由同一刷新流程衔接单项刷新与批量暂存。现有 API、Pi 活动档案快照、native/profile 来源、空字段优先级、读取日志和 fresh-for-run 语义均按现有测试保留。
- [x] R2 Tab 摘要执行。用按 CLI 选取的策略将 provider 快照和对应 runner 启动配对；宿主集中管理隔离目录、取消、限额和清理。七条既有 CLI 路径与 Pi 当前路由保持兼容。回归覆盖配置快照、权限、会话隔离、失败、取消和输出判定。
- [x] R3 Loop+ 决策示例。将示例生成交给以状态为键的工厂，复用验收证据生成，仅构建当前冻结契约要求的示例。保留例文、状态顺序、冻结 ID、验收版本及 JSON 形状。解析、helper、调度和收尾门禁沿用现有契约。

范围限于以上内部职责。Loop 任务存储的两个追加入口虽有少量重复，共享化收益不足以承担并发身份提交的变更风险。上下文压缩继续使用已有策略接口，Kimi 所有权检查有独立语义。

## 影响面与风险

- 代码分别位于 `src/config/configuredModelRepository.ts`、`src/extensionHost/conversationTaskSummary.ts`、`src/extensionHost/loopPlusPromptBuilders.ts` 及相应策略、工厂和测试模块。
- 摘要验证重点是配置输入在 capture 阶段冻结、只读/拒绝工具、输出上限和取消清理。配置刷新重点是 commit 前缓存不可见和运行时重新读取。协议示例重点是提示输出和冻结契约等价。
- 三项在不同路径实施，各自可独立回退。设计说明、来源引用和整体回归由主审集中更新。

## 验证计划

- 基线 `npm run build` 通过。
- 基线 `node --test dist/test/config/configuredModelRepository.test.js dist/test/session/conversationTaskSummary.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js` 通过 92/92。
- 合并后从同一组三份测试开始，扩大到模型选择、摘要浮层、协议解析及 helper，再执行 `npm run test:unit`。记录真实 CLI 覆盖边界及失败归因。
- 性能验收核对读取次数、并发准备、摘要字节/计时边界和示例构建范围。界面验收核对摘要消费路径及提示协议外部输出。

## 测试与清单同步

各子任务补足相应的行为等价护栏。主审据合并差异同步运行时与调度设计文档，检查 ontology 来源路径并运行校验。按原契约实施时功能清单无需更新，结论在验收时复核。

## 任务列表

- [x] 核对现有调用、候选边界和基线
- [x] 并行实施三项及独立回归
- [x] 复核交付、同步架构来源并整体验证
- [x] 完成 Loop+ 验收并归档

## 当前结论

R1、R2 和 R3 均已正式验收。R3 首次验收因基础检查和细则算法仍有重复而返工。最新 attempt 已将 `accept` 与 `completed` 的基础检查合并到 `acceptanceChecks`，基础与附加验收细则共用 `createLoopPlusExampleCriteria`。

| 需求 | owner 与最终 attempt | 交付与主审结果 |
| --- | --- | --- |
| R1 配置模型刷新 | `config-model-refresh` / `lp1-config-model-refresh` | `configuredModelRepository.ts` 的类型化策略统一准备和发布。仓储、模型选择、配置所有权 55/55，覆盖并行准备、提交可见性、Pi 档案和运行时直接读取。 |
| R2 对话 Tab 摘要 | `tab-summary-execution` / `lp2-tab-summary-execution` | `conversationTaskSummaryStrategies.ts` 配对配置快照与 runner，`conversationTaskSummary.ts` 持有生命周期。摘要与浮层 40/40，覆盖只读、迟到结果、流限额和清理。Chromium 280px、960px 检查摘要更新、布局、ARIA、焦点和 Escape。 |
| R3 Loop+ 决策示例 | `loopplus-decision-examples` / `lp4-loopplus-decision-examples` | `loopPlusProtocolExamples.ts` 按冻结契约生成示例并复用证据。定向提示 56/56，与 `HEAD` 对照的 876 段示例逐字一致，覆盖八种状态。 |

无补充需求。可维护性专项核对了三处职责边界和共享实现。性能专项通过调用路径和测试核对了 R1 的读取与并行准备、R2 的限额及清理、R3 的按需构造。体验专项覆盖 Tab 摘要和提示例文，浏览器验证使用模拟 VS Code 消息桥。真实 CLI/provider、图形扩展宿主、Windows 原生和实际时延属于验证覆盖边界。功能清单继续适用，因为用户可见契约保持一致。设计说明和 ontology 来源已同步。

### 主审验证记录

- 三项正式验收后，在共享工作区执行 `npm run build`（退出 0）与下列九份定向回归（退出 0，267/267）。`npm run test:unit` 退出 1，6,551 通过、9 失败、21 跳过。额外两项出现在并行 Pi 改动的 `interactiveTurnPi.test.js` 与 `piReplay.test.js`，定向重跑复现相同错误。两份测试在未改动的 `HEAD` 和下述重构副本均为 7/7。
- 用 `git archive HEAD` 建立独立源码，叠加本任务的五份实现、四份测试，再运行 `npm run build`（退出 0）和 `npm run test:unit`（退出 1），得到 6,549 通过、7 失败、21 跳过。按测试定位、名称、错误与断言差异逐项比对，7 项均在未改动的 `HEAD` 重现，涉及 `grokConfigModels`、`subtaskCliExecution`、`loopPlusModeEntry`、`looppluswebviewintegration`。
- 最终证据位于 `~/work/tmp/20261214/loop-refactor-main-final/` 的 `build.log`、`targeted.log`、`full-unit.log`、`scoped-full-unit.log`、`{shared,scoped,baseline}-pi.log` 和 `compare-failures.log`。独立基线日志位于 `~/work/tmp/20261214/loop-refactor-main-r2/baseline/other-failures.log`。Webview 夹具依赖的排查记录已补到 [PITFALLS.md](../../../runbooks/PITFALLS.md#webview-源码抽取夹具必须补齐真实依赖)。

```sh
node --test dist/test/config/configuredModelRepository.test.js \
  dist/test/extensionHost/cliModelSelectionStrategies.test.js \
  dist/test/config/currentConfigOwnership.test.js \
  dist/test/session/conversationTaskSummary.test.js \
  dist/test/webview/conversationtabsummarytooltip.test.js \
  dist/test/extensionHost/loopPlusPromptBuilders.test.js \
  dist/test/loop/loopPlusDecisionContract.test.js \
  dist/test/loop/loopPlusDecision.test.js \
  dist/test/loop/loopplusdecisionhelper.test.js
```

- R3 最新 attempt 合入后，主审 `npm run build` 退出码 0，九个定向文件 267/267。重跑下述基线对照命令，56/56 通过，247 次提示构造覆盖的 876 段示例逐字一致。`git diff --check` 与 ontology 校验通过。新日志位于 `~/work/tmp/20261214/loop-refactor-main-r4/`。

- R3 首次主审重新执行 `npm run build` 并合跑三项目标范围的九个文件，267/267。`node --test --require "$HOME/work/tmp/20261214/loop-refactor-main-r3/compare-protocol.cjs" dist/test/extensionHost/loopPlusPromptBuilders.test.js` 在相同提示模式、输入和规则资源上对照 `HEAD`，执行 56/56，用 247 次提示构造覆盖八种状态，876 段示例逐字相同。记录位于 `~/work/tmp/20261214/loop-refactor-main-r3/`。

- R1 最新隔离整仓编译 `./node_modules/.bin/tsc -p . --noEmitOnError --outDir "$HOME/work/tmp/20261214/loop-refactor-main-r1/dist"` 退出码 0。在同一隔离输出执行仓储、模型选择、配置所有权三个文件合计 55/55，包含原派发指定的 46 项。确认过期刷新被丢弃、Pi 单一快照换档即失效、运行 resolver 绕开展示缓存。证据位于 `~/work/tmp/20261214/loop-refactor-main-r1/`。

- `npm run build` 通过。`node --test dist/test/session/conversationTaskSummary.test.js dist/test/webview/conversationtabsummarytooltip.test.js` 通过 40/40。最初浮层 20 项均缺 `isCliChoiceEnabled`，未修改的 `HEAD` 上同样复现。主审让 VM 夹具加载实际 bootstrap 的 CLI 过滤函数，分页断言读取真实标签文本节点。摘要 20 项覆盖 provider 快照、只读/拒绝权限、取消后的迟到结果、结构流超限、无效输出和先停止后删除目录。真实 CLI/provider 和图形扩展宿主未运行。
- 生成的完整 Webview 在本机 headless Chromium 的 280px 和 960px 两种宽度验证摘要刷新、窄屏边界、悬停与键盘焦点、Escape 隐藏且保留焦点，并确认未向模拟宿主发送请求。执行脚本和日志位于 `~/work/tmp/20261214/loop-refactor-main-r2/`。
- R1 和 R3 的六份定向测试文件合计 216/216。`npm run test:unit` 结果为 6,551 通过、7 失败、21 跳过。使用独立 `git archive HEAD` 源码重新编译后，在 `grokConfigModels`、`subtaskCliExecution`、`loopPlusModeEntry` 和 `looppluswebviewintegration` 四个文件复现同样的 7 项失败。当前与 `HEAD` 对照日志分别为 `full-unit.log` 和 `baseline/other-failures.log`。功能清单仍适用，设计说明与 ontology 已补充实现引用。
