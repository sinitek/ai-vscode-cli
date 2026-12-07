# Loop 群聊停止态新任务继续

- 日期：2026-12-07
- 类型：feature
- 关联计划：无（本功能独立；工作区既有 active 计划不因本任务改写）
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-07
- claim_ttl：本轮
- handoff_to：无

## 背景

Loop 和 Loop+ 群聊在任务中止后仍显示普通沟通操作。用户希望在停止态收起“我要提问”和“补充需求”，并从原任务建立一个配置相同的新任务，提示它接续原任务完成工作。

## 目标

为 Loop 和 Loop+ 群聊增加确认式“新任务继续”入口。确认后使用当前调度模式创建新任务，不恢复原任务 ID，提示词包含原任务 ID，并复用原任务主模型、子模型路由、配置档案和思考力度。

## 范围

- 调整群聊停止态按钮投影，隐藏“我要提问”和“补充需求”，在按钮列最右侧显示“新任务继续”。
- 增加中文确认弹窗，说明新任务会接续当前任务继续完成。
- 宿主校验原任务仍为可操作的停止态后，按 Loop / Loop+ 原模式新建并启动任务。
- 新任务提示词格式：`<原任务ID> 请继续这个任务 (Loop/Loop+) 执行，完成任务。`。
- 两种模式继承主子模型路由及配置身份；Loop+ 保留任务子任务模式和角色路由。
- 更新回归测试、产品功能清单和相关 Ontology 规则。

## 非目标

- 不修改原任务状态、会话或消息。
- 不对原任务执行恢复或使用 `resumeTaskId`。
- 不改变同任务“继续执行”、全局模型偏好或既有 Loop 调度策略。
- 不读取 `~/.sinitek_cli` 运行数据；当前任务事实以仓库代码和测试为准。

## 验收标准

- [x] Loop 与 Loop+ 处于停止态时均隐藏“我要提问”和“补充需求”，并在按钮列最右侧展示“新任务继续”。
- [x] 点击后先出现中文确认，明确新任务会接续当前任务继续完成；取消不启动任务。
- [x] 确认后只创建并启动一个新任务，保留原调度模式，提示词包含原任务 ID 和对应 `Loop` / `Loop+` 文案。
- [x] 新任务继承原主子模型路由、配置身份及思考力度；Loop+ 同时保留原子任务模式/角色路由。
- [x] 非停止态、已过期或重复请求由宿主拒绝，不复活原任务。
- [x] 相关单测通过，`npm run build` 通过，群聊 Webview 页面验证无 UI/交互回归，Ontology 校验通过。

## 影响面

- 代码目录：`src/webview/loopGroupChatPanel.ts`、群聊面板类型/消息桥、`src/extension.ts`、Loop/Loop+ 任务创建编排。
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`、本计划。
- 配置与脚本：更新 `scripts/loop_plus_continue_refresh_smoke.cjs` 以覆盖停止态入口并将其它提问/补充用例使用活动态夹具。

## 风险与缓解

- 风险：沿用恢复入口可能会续跑原任务，或漏掉 Loop+ 的角色模型路由。
- 缓解：新建入口显式不传 `resumeTaskId`，测试新任务 ID、模式及完整路由快照。
- 风险：Webview 过期状态可能重复创建任务。
- 缓解：宿主再次校验停止状态，并确保同一确认请求只受理一次。

## 验证计划

- 最小相关验证：Loop/Loop+ 群聊状态投影、webview 消息处理、两条任务创建路径的相关回归测试。
- 构建：将当前工作区复制到 `/Users/fangjiawei/work/tmp/20261207/loop-new-task-continuation/verify`，在该隔离副本执行 `npm run build`，通过。
- 定向单测：`node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`，561/561 通过。
- Chromium smoke：在隔离副本执行 `PLAYWRIGHT_MODULE=/tmp/zq-playwright-smoke/node_modules/playwright LOOP_NEW_TASK_CONTINUE_EVIDENCE_DIR=/Users/fangjiawei/work/tmp/20261207/loop-new-task-continuation/browser-evidence node --test scripts/loop_plus_continue_refresh_smoke.cjs`，32/32 通过；覆盖 Loop / Loop+ 260px 与 1280px、按钮顺序、显示状态、点击消息及既有群聊交互。截图保存在临时目录。
- 本体与空白检查：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`、JSON 解析和 `git diff --check` 均通过。

## 测试与清单同步

- 单元测试新增/更新：停止态 UI、Loop 和 Loop+ 新任务创建/配置继承/过期门禁。
- 单元自测结果：构建通过；4 份定向编译后测试共 561/561 通过；Chromium smoke 32/32 通过。
- 失败处理记录：初次 Chromium smoke 使用 `stopped` 状态验证提问/补充需求操作，和本次停止态隐藏契约冲突，导致夹具超时。将这些交互用例切换为 `running` 并让刷新帮助函数遵循传入的状态后重跑；最终全套通过。分类为既有 smoke 夹具状态过期，未发现实现缺陷。
- 功能清单：需要更新，记录群聊停止态新建接续任务。
- 相关文档同步：已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`、`plugin.rule.loop_continue_model_choice` 和 `loop-group-chat-state-boundaries.md`。

## 任务列表

- [x] 核对规则、现有状态边界和 Loop / Loop+ 任务入口
- [x] 实现停止态按钮与确认交互
- [x] 实现宿主新建启动及模型配置继承
- [x] 补回归测试并同步产品清单与 Ontology
- [x] 完成构建、单测和页面验证并归档计划

## 决策记录

- 2026-12-07：提示词中的消息标识使用群聊绑定的原任务 `task.id`；新任务由现有创建流程生成 ID。
- 2026-12-07：继续使用原 `schedulingMode`，但不传 `resumeTaskId`，避免误恢复原任务。

## 当前结论

功能已交付。停止态入口在 Webview 可见性、点击桥接、宿主确认与重复请求门禁中覆盖；Loop 和 Loop+ 都新建任务而不恢复原任务，并传递原任务执行配置快照。构建、定向测试、Chromium smoke、本体和空白校验均通过。验证在隔离临时副本完成，未读取 `~/.sinitek_cli`，未执行真实 CLI 或已安装扩展宿主。
