# 设计文档导航

本目录记录实际实现的职责边界、状态转换、关键并发约束与设计取舍。系统架构入口为 `ARCHITECTURE.md`，验证规则入口为 `.ch/docs/TESTING.md`；用户可见能力与验收范围以 `.ch/docs/product-specs/` 为准。

## Loop 与会话

- [loop-plus-scheduling.md](loop-plus-scheduling.md)：Loop+ scheduler 状态、准入与并发、依赖、冻结验收、报告确认、完成门禁及提交顺序。崩溃恢复细节和群聊投影分别由下两篇维护。
- [loop-crash-recovery.md](loop-crash-recovery.md)：经典 Loop / Loop+ 的宿主失联、冷启动与存活宿主巡检、回执对账、存储提交失败和显式续跑。
- [loop-group-chat-state-boundaries.md](loop-group-chat-state-boundaries.md)：群聊只读投影、状态标签、操作权限、响应式布局、加载反馈和子任务入口。
- [loop-subtask-session-reuse.md](loop-subtask-session-reuse.md)：子任务跨 attempt 的会话绑定、兼容条件和会话复用边界。
- [loop-group-chat-bubble-limit.md](loop-group-chat-bubble-limit.md)：Loop / Loop+ 群聊显示气泡限额、保护项和窗口裁剪。
- [chat-bubble-retention.md](chat-bubble-retention.md)：普通聊天气泡的历史保留与清理。

## 扩展运行时与消息边界

- [vscode-cli-extension-runtime.md](vscode-cli-extension-runtime.md)：扩展运行时分层、组合根和宿主职责。
- [cli-process-runtime.md](cli-process-runtime.md)：本地 CLI 子进程生命周期与输出处理。
- [codex-node-runtime.md](codex-node-runtime.md)：Codex 与 Node 运行时兼容边界。
- [session-message-repository.md](session-message-repository.md)：会话消息持久化仓储边界。
- [settings-message-commands.md](settings-message-commands.md)：设置消息命令、Facade、领域依赖、刷新契约和扩展方式。
- [config-center-request-commands.md](config-center-request-commands.md)：配置中心请求命令和服务/宿主边界。
- [config-toml-parser.md](config-toml-parser.md)：TOML 配置解析兼容行为。

## 配置与技能

- [skill-archive-installation.md](skill-archive-installation.md)：Skills ZIP 安装的兼容 Facade、来源发现与安全安装。
- [prompt-rule-index.md](prompt-rule-index.md)：提示词规则目录、角色索引、回退和验证记录。
