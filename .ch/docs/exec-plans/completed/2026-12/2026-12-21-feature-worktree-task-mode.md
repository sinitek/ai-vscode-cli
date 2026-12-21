# 工作区 Worktree 任务模式

- 日期：2026-12-21
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-21
- claim_ttl：本轮
- handoff_to：无

## 背景

聊天输入区需要提供工作区级 worktree 开关。开启后，Vibe 任务及 Loop / Loop+ 子任务的执行提示要求模型创建 Git worktree，默认放在当前工作区 `.worktree` 的子目录，并在任务完成后合并回当前工作区。

## 目标

保存并恢复工作区 worktree 设置，在新建任务时固定设置快照，按执行角色把规则注入 Vibe 和 Loop / Loop+ 子任务提示词。

## 范围

- 在常用指令左侧新增默认关闭的 worktree 复选框。
- 按工作区保存勾选状态并在面板状态中恢复。
- Vibe 任务启用时加入 worktree 补充要求。
- Loop / Loop+ 启用时将要求加入子任务执行提示词。
- 默认 worktree 父目录为当前工作区 `.worktree`，具体子目录名由任务决定。
- 同步功能清单、设计事实来源与 ontology。

## 非目标

- 插件直接创建、管理或合并 Git worktree。
- 修改发布或 Git 交付流程。

## 验收标准

- [x] 新设置默认为关闭，切换后重开同一工作区可恢复。
- [x] 仅启用时 Vibe 的实际模型提示包含 worktree 规则。
- [x] 启用时 Loop / Loop+ 的每个执行子任务提示包含相同规则，关闭或旧任务缺省时不包含。
- [x] 默认目录说明为当前工作区 `.worktree` 子目录，完成后合并至当前工作区。
- [x] 构建、相关单测与 ontology 校验通过。

## 影响面

- 代码目录：`src/webview/`、工作区设置、面板状态、Vibe 与 Loop 执行提示。
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、相关 design doc、ontology。
- 配置与脚本：无。

## 风险与缓解

- 风险：任务启动后工作区切换或开关修改影响已启动 Loop 的后续子任务。
- 缓解：在 Loop 任务记录保存启动时快照，旧记录缺省按关闭处理。

## 验证计划

- 最小相关验证：工作区设置持久化、Webview 复选框与提示构建器定向测试。
- 单元自测命令：按 `.ch/docs/TESTING.md` 运行对应测试。
- 扩展验证：`npm run build`，运行 ontology validate。

## 测试与清单同步

- 单元测试新增/更新：工作区偏好保存、Loop 快照跨落盘、规则文本及实际 runPrompt 角色门禁、设置保存失败、输入区静态位置。
- 单元自测结果：最终 546/546 通过，无失败、取消或跳过。
- 失败处理记录：首次 124 项中 1 项失败，定位为显式任务归一化遗漏 worktreeEnabled，已补入 mapper。扩大回归首次 228 项中 1 项失败，发现独立提问复用 Vibe 计时分类，已按 loopAsk 和 loopTaskId 排除该路径。最终回归全部通过。
- 功能清单：已在当前清单同步。
- 相关文档同步：运行时设计及 ontology 已同步，ontology validate 通过。

## 任务列表

- [completed] 核对工作区设置、聊天输入区与任务提示构建器
- [completed] 实现工作区开关与提示规则快照
- [completed] 更新功能清单、设计文档与 ontology
- [completed] 运行定向测试、构建和 ontology 校验

## 决策记录

- 2026-12-21：Loop / Loop+ 使用任务记录快照，使后续子任务提示不受当前面板开关或活动工作区切换影响。
- 2026-12-21：未特别指定目录时，要求执行模型在当前工作区 `.worktree` 下创建子目录。

## 验证记录

- `npm run build` 通过。
- `node --test dist/test/core/workspaceSettingsStore.test.js dist/test/core/worktreeTaskRule.test.js dist/test/loop/loopTaskStore.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/loop/loopTaskStoreCoreCoverage.test.js dist/test/extensionHost/loopPlusHandoffContracts.test.js dist/test/loop/loopPlusAcceptanceCompletionGate.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js dist/test/session/sessionMessageActions.test.js dist/test/extensionHost/loopPlusEntryRouting.test.js` 546/546 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
- `git diff --check` 通过。
- Chromium 使用本机 Google Chrome headless 与临时安装的 Playwright 1.56.1，加载真实生成 HTML 和运行脚本，通过模拟 VS Code 桥测试。360px / 1280px × Vibe / Loop / Loop+ 共 6 个场景通过，覆盖默认关闭、勾选与取消设置消息、状态恢复、位置与对齐，页面错误为 0，已查看窄屏截图。
- 本轮未启动真实 CLI 或 Extension Development Host，未验证模型实际创建、合并或清理 worktree。创建、合并与清理由模型接收补充规则执行。
- 本次业务事实已经同步规格、设计文档与 ontology，按 MEMORY.md 无需另写热区事件。
- 本次召回、浏览器临时依赖、脚本、日志及截图在验证完成后清理。

## 当前结论

需求已完成。Loop / Loop+ 按创建父任务时的开关快照执行，旧记录缺省关闭。规则默认使用原工作区 .worktree 的子目录，明确原工作区绝对路径为创建基准与合并目标，合并核对后使用 git worktree remove 清理本任务目录。面板只保存选项并发送规则，Git 操作由执行模型按规则完成。
