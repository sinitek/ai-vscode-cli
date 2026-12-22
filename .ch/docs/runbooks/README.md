# Runbooks 目录说明

这里集中维护可执行的本地开发、配置和故障排查步骤。按当前症状选取专题手册；无法归入专题的真实故障按症状检索 [避坑指南](./PITFALLS.md)。

## 按症状查找

- Loop+ 暂停、重启后锁忙、巡检未恢复或任务标签异常：先读 [Loop+ 未完成目标时暂停的排查方法](./loop-plus-stop-diagnosis.md)，再按其中的日志判据定位。
- CLI 请求无法停止、进程未排空或清理边界不清：读 [CLI 停止请求、真实排空与清理边界](./cli-process-stop-lifecycle.md)。
- Grok 模型、语义回放、任务列表或上下文用量异常：读 [Grok 配置与接口兼容](./grok-model-config.md)。
- Kimi Code 安装、认证、模型档位或命令找不到：读 [Kimi Code 配置与排障](./kimi-code-config.md)。
- 开发启动、构建、隔离验证、打包或本机调试：读 [本地开发与打包手册](./local-development.md)。
- 其它已知故障：在 [PITFALLS](./PITFALLS.md) 按症状、CLI、平台或日志字段查找；已修复和已下线模式见 [历史归档](./PITFALLS_HISTORY.md)。

## 文档索引

- [PITFALLS.md](./PITFALLS.md)：仍有行动价值的故障判据、根因、处理和验证证据。
- [PITFALLS_HISTORY.md](./PITFALLS_HISTORY.md)：已修复、废弃、仅历史版本有效或已下线模式的完整记录。
- [local-development.md](./local-development.md)：开发与本地验证操作。
- [热区记忆维护指南](./memory-maintenance.md)提供条目字段、填写示例和复核步骤。
- [cli-process-stop-lifecycle.md](./cli-process-stop-lifecycle.md)：停止、排空和清理证据合同。
- [loop-plus-stop-diagnosis.md](./loop-plus-stop-diagnosis.md)：Loop+ 暂停与恢复诊断。
- [grok-model-config.md](./grok-model-config.md)：Grok 模型配置和运行行为排障。
- [kimi-code-config.md](./kimi-code-config.md)：Kimi Code 接入与失败处置。
- [pitfalls/](./pitfalls/)：Harness、代理规则、工程工具和文档计划的专题记录入口。
- Codex Windows thread handoff 的隔离验证边界及清理故障证据见 [参考记录](../references/codex-thread-handoff-windows-validation.md)；当前用户可见契约以 [CLI runtime reference](../references/cli-runtime-reference.md) 为准。
- Node、ACP 压缩探针和交付历史见 [references 索引](../references/index.md)，属于有日期的历史证据，不是通用操作授权或当前版本保证。

## 维护规则

- 面向接手者写清症状、适用条件、判据、根因、处理命令或动作、回退条件及验证证据；保留平台差异和证据边界。
- 新增真实故障先检索本目录和相关事实来源。相同根因应归并，只有触发条件或处置实质不同才拆分；不要仅因表象相似而合并。
- 仍有行动价值的记录放在 PITFALLS 或对应专题；彻底修复、废弃流程、历史版本和下线模式移入历史归档，并留下适用版本或时间。
- 不要把关键操作只留在聊天或平台 wiki。尚未形成稳定规避动作的风险先放在 `.ch/docs/memory/ACTIVE_RISKS.md`。
