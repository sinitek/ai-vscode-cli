# 携宁 CLI 助手

《携宁 CLI 助手》为 VS Code 提供一个统一的 AI 工作台。无需离开编辑器，即可使用本机的 Codex、Claude、OpenCode、Grok、DSH 或 Kimi Code CLI 进行对话、编程和复杂任务协作。支持主模型和子模型使用不同的 cli 执行。

Loop+ 由主任务规划和拆分需求、派发子任务，并验收交付。

![Loop+ AI 协作流程：主模型规划拆分、子模型编码、闭环验收与交付](media/loop-plus-intro.jpg)

使用教程：
[https://www.yuque.com/hunjfang/ul749m/pkxei0ie9gc8bmim?singleDoc#](https://www.yuque.com/hunjfang/ul749m/pkxei0ie9gc8bmim?singleDoc#)

## changelog
### 1.x.x
- bugfix & 体验优化

### 1.13.0
- vibe 模式也支持在用户要求下调用所有 cli 的 vibe 模式作为并行，灵感来自 orca
- 在经典 Loop 和 Loop+ 中，同一工作区、同一父任务下且本轮通信工具可用的子任务，可以互相提问、回复原问题和发送定向通知，灵感来自 orca。消息直接作为带发送者头像的群聊气泡展示，并以 `@接收者` 开头。具体 CLI 支持见[功能清单](.ch/docs/product-specs/FEATURE_INVENTORY.md#loop-群聊成员状态)。
- 这些子任务也可以提交静默业务进度，灵感来自 orca。在群聊成员区可查看各子任务本次执行的最新「业务进度」。更新只刷新群聊，不会唤醒主模型、改变父任务百分比或代替正式汇报。

### 1.12.0
- 增加是否使用 worktree 的选项

### 1.11.0
- 新增 Pi Agent 支持

### 1.10.0
- Loop+ 使用 cli 的 fork 能力进行并行验收，提高验收效率

### 1.9.0
- Loop/Loop+ 支持运行时模型切换
- Loop/Loop+ 逻辑优化提高主子模型协同效率
- Loop+ 已验收的任务可以点击方便查看验收结果

### 1.8.0
- cli 配置支持解析 url 列出模型来快捷导入
- 任务完成或者人机交互会主动提醒， windows 还会在导航栏闪烁。

### 1.7.0
- Loop+ 支持全栈和前后端不同模型两种配置
- Loop/Loop+ 任务优化逻辑提高效率

### 1.6.0
- Loop+ 模式新增验收方案设置
- 优化一个重要逻辑，当打开多个 vscode 时执行任务一瞬间会使用当前所见的配置，之前是可能不一致。

### 1.5.0
- 新增 zcode 支持

### 1.4.0
- 新增 kimi code 支持
- 增加人机交互历史记录查看功能

### 1.3.0
- 此插件增加图标
- 新增 dsh 支持
- 优化 Loop+ 模式并行逻辑，提高效率
- 对话气泡支持图片/svg的展示和预览
- 任务总结经常会以 svg 做补充展示

### 1.2.1
- 首次发布 vscode 市场
