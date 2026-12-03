# Loop / Loop+ 子任务标签启动状态

- 日期：2026-12-03
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-03
- claim_ttl：本轮
- handoff_to：

## 背景

自动创建的子任务标签先收到运行事件、后进入完整标签状态。Webview 会在接收状态时清理尚未登记的标签运行标记，而宿主尚未启动 runner，因此首次完整状态短暂显示为空闲，可能被用户关闭。

## 目标

让 Loop 与 Loop+ 子任务在执行准备和 runner 启动期间都由宿主明确标记为运行中；终止或准备结束时清理该标记。

## 范围

- 在 Loop 子任务 tab 生命周期中记录启动准备归属。
- 将该归属计入宿主运行状态，完成状态投影和关闭保护。
- 补充消息先到、标签完整状态后到的回归测试，并同步验证结论。

## 非目标

- 不改 Loop/Loop+ 调度、runner 启动规则或标签视觉样式。
- 不访问 `~/.sinitek_cli` 运行数据。

## 验收标准

- [x] 新创建或续接的子任务标签首次完整状态就显示运行中且不可关闭。
- [x] 准备失败、停止和运行终态清除临时运行归属。
- [x] Loop 与 Loop+ 共用同一子任务状态路径。

## 影响面

- 代码目录：`src/extension.ts`、`src/extensionHost/loopSubtaskTabs.ts`、相关 session/Webview 测试。
- 文档目录：本计划；产品规格已有启动反馈契约。
- 配置与脚本：无。

## 风险与缓解

- 临时归属未清理会造成标签持续显示运行中；由终态消息和 `runPrompt` 收尾双重清理，并验证准备失败路径。

## 验证计划

- 最小相关验证：子任务 tab 与 Webview run-status 编译后单测。
- 单元自测命令：`npm run build && node --test dist/test/session/sessionTabCliSwitch.test.js dist/test/extensionHost/loopSubtaskTabs.test.js dist/test/webview/tabRunStatus.test.js`。
- 扩展验证：不需要真实 CLI；此改动只验证启动归属与首帧状态。

## 测试与清单同步

- 单元测试新增/更新：覆盖启动消息早于 tab 快照、完整状态投影与归属清理。
- 单元自测结果：`npm run build` 通过；定向测试 78 项全部成功。
- 失败处理记录：首次构建发现测试夹具状态类型不完整，补齐后构建通过；定向测试期间调整夹具状态序列以覆盖过期快照先到，再次构建与 78 项测试通过。
- 功能清单：在既有“Loop/Loop+ 子任务派发反馈”契约中补充启动归属、关闭保护与清理事实。
- 相关文档同步：运行时设计文档记录启动期间完整状态投影和终态清理；本体现有运行标签规则已覆盖该语义，无需更新。

## 任务列表

- [completed] 查明宿主启动归属与 Webview 首次状态时序
- [completed] 补充准备阶段运行归属和清理逻辑
- [completed] 增加回归测试并运行构建和定向单测

## 决策记录

- 2026-12-03：保留现有立即发送的 `runStatus:start`，并让完整宿主状态在 runner 启动前投影同一运行事实。

## 当前结论

临时启动归属记录父/子任务身份，并在 runner 生命周期期间保护完整状态投影和 tab 关闭锁。终态消息或 `runPrompt` 收尾清理归属。构建及三份相关测试通过；未启动真实 CLI 或 VS Code Extension Host。
