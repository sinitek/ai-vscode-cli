# Loop+ 并行验收气泡标题

- 日期：2026-12-06
- 类型：feature
- 关联计划：[会话接管、模型面板状态与附件预校验重构](./2026-12-06-refactor-session-adoption-model-panel-attachments.md)。两份交付共用一次整体回归。
- 状态：completed
- 负责人：Loop+ 主审

## 背景

用户补充要求将 Loop+ 群聊中并行验收对应的气泡标题显示为“并行验收”，当前误显示为“主任务”。这是独立于三个行为保持不变重构的用户可见行为变更，因此单独记录 feature 计划。

## 目标

Loop+ 群聊中，已完成并行验收的结果气泡显示“并行验收”。历史记录和新结果均按实际完成该事件的验收方式识别。已覆盖的结构化 `status=parallel_review` 发起决策继续使用同一文案。

## 范围

- 核实现有群聊 transcript 解析和标题渲染关系，以有效结构化决策状态区分 parallel_review 气泡。
- 增加回归测试，证明普通主任务气泡和其他决策气泡继续显示“主任务”。
- 更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。

## 非目标

- 不更改消息正文、调度、验收结论或 reviewer 对话内容。
- 经典 Loop、子任务发言与普通主审结果沿用既有标题。
- 不做布局、样式、文案语言或键盘交互改版。

## 验收标准

- [x] 有效 `parallel_review` 主任务决策气泡使用精确标题“并行验收”。
- [x] 回放指定历史任务，核对已完成验收的结果标题。渲染回归覆盖首次打开、历史重开与内容刷新。
- [x] 普通 Loop+ 决策、普通主审结果及经典 Loop 的主任务气泡使用原有标题。
- [x] 自动化回归、TypeScript 构建和 headless Chromium 群聊 smoke 通过。
- [x] 功能清单记录了发起决策与完成结果的命名依据、实现与测试入口。

## 影响面

- 代码入口：`src/loopPlusPanelProjection.ts` 投影持久化 attempt，`src/loopGroupChatAcceptance.ts` 解析结果元数据，`src/webview/loopGroupChatPanel.ts` 选择标题。
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 浏览器回归脚本：`scripts/loop_plus_continue_refresh_smoke.cjs`。

## 风险与缓解

- 风险：用正文子串匹配可能误将普通回答中的 `parallel_review` 字样当成决策状态。
- 缓解：只识别现有主任务结构化决策响应的状态字段，并测试近似正文不匹配的情况。

## 验证计划

- 最小相关验证：隔离 TypeScript 编译及 Loop 群聊测试。
- 单元自测命令：将源文件编译到 `~/work/tmp/20261206/loop-plus-parallel-title/dist`，运行对应编译后 Node 测试。
- 扩展验证：所有实现完成后由主任务统一运行 `npm run build`、Loop 群聊回归和项目现有 headless Chromium 群聊 smoke；记录运行结果及交互覆盖边界。

## 测试与清单同步

- 单元测试新增/更新：覆盖 parallel_review、普通主决策、验收结果以及近似内容。
- 单元自测结果：隔离编译退出码为 0，群聊面板、Loop+ 群聊与验收元数据三组 Node 测试共 138 项通过。
- 失败处理记录：首次实现仅识别发起决策。回归补入生产 helper 的单项和批量格式，以及历史结果逐条核对事件身份的测试。并发修改期间曾出现 `TS2304`，最新隔离编译成功。整体回归中校正了标题提取器误计 thinking 气泡的断言。
- 功能清单：已更新 [Loop+ 并行验收决策气泡标题](../../../product-specs/FEATURE_INVENTORY.md#2026-12-06-loop-并行验收决策气泡标题)。
- 相关文档同步：只同步本计划和功能清单；业务状态及外部协议不变，通常无需 ontology 更新。

## 任务列表

- [x] CodeGraph 定位群聊 transcript speaker/title 路径并检查既存修改边界。
- [x] 实现 parallel_review 发起决策气泡标题及定向回归。
- [x] 已完成的验收按持久化事件归属展示，历史回放和匿名回归覆盖两种标题。
- [x] 功能清单、定向回归和整体回归均已完成。

## 决策记录

- 2026-12-06：以结构化决策状态识别 parallel_review 气泡，不匹配任意自然语言正文中的同名字符串。

## 当前结论

发起决策按结构化事件字段识别。完成后的每条结果按同一事件 ID 对应的历史 attempt 判定。前言和各条目中的事件均可确认为并行验收时，标题显示“并行验收”。普通、未知、损坏或混合身份显示“主任务”。

指定历史在最终只读回放中通过生产投影和增量渲染入口输出 163 条验收结果，其中 75 条显示“并行验收”，88 条显示“主任务”。最终 `npm run build` 和 `git diff --check` 均退出 0。共享构建的 185 项定向测试通过，包含此前失败的 Markdown 标题断言。

`node --test scripts/loop_plus_continue_refresh_smoke.cjs` 在 headless Chromium 中运行 26 项，全数通过。260px 与 1280px 两种视口中的发起和结果标题均完整可读。刷新、延迟加载历史及展开结果依据后内容正确。既有键盘、Escape、焦点归还和禁用后恢复用例通过。浏览器回归使用匿名夹具，未在真实 VS Code 窗口或 Windows 原生环境中复验。
