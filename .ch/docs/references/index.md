# 参考资料索引

## 当前运行时入口

- [CLI 接入参考](cli-runtime-reference.md)：插件当前支持矩阵、公共消息/配置契约、Runner 生命周期及平台排障入口；详尽且按 CLI 所有的契约应读下列专题，不在此重复。
- [DSH 自定义 provider 配置契约](dsh-custom-provider-contract.md)：provider 配置、凭据边界、字段默认值、插件运行行为与本机实测范围。
- [DeepSeek Harness API 契约](deepseek-harness-api-reference.md)：上游 `@deepseek-ai/dsh@0.2.1-rc.2` API/ACP 字段与方法；该版本为 release candidate，结论适用条件以文档各节标注为准。
- [Kimi Code 官方资料与插件接入对照](kimi-code-official-reference.md)：官方字段、命令/平台差异、ACP 能力、版本观测、插件差异及验证日期。
- [Claude 当前上下文用量](claude-context-usage.md)：Claude SDK 当前请求 token 口径、窗口容量、消息字段和 2026-11-10 验证边界。
- [OpenCode 上下文占用与容量适配](opencode-context-usage.md)：OpenCode JSONL 用量、模型窗口字段、宿主消息及 2026-11-10 / `1.18.35` 证据边界。
- [CLI 上下文压缩能力核查](cli-context-compaction-audit.md)：2026-11-10 DSH/Kimi ACP 隔离探针快照；只适用于记录中的安装版本，不代表当前安装版本。

## 对齐与外部资料

- [Codex 官方规范对齐说明](codex-official-alignment.md)：仓库骨架与 Codex 官方规范的对齐范围。
- [权威 Skills 参考](authoritative-skills.md)：外部技能来源、适用边界与复用建议。
- [CodeGraph 参考](codegraph.md)：CodeGraph 可选集成、启用流程和使用边界。

## 历史验证记录

- [Codex Windows 会话交接验证](codex-thread-handoff-windows-validation.md)：记录中的 Windows ARM64 / Codex `0.162.1` 环境；不代表 macOS/Linux 或真实 VS Code 多窗口验收。
- [Codex 1.7.6 回归验证](codex-1.7.6-regression-validation.md)：LP83/LP84 回归摘要；Marketplace 包与最终 Git 构建有运行时差异，不能据此声称最终构建已发布。
- [Codex 原生压缩宿主验证](codex-compaction-native-host-validation.md)：VS Code `1.145.0` 更新锁阻止 Extension Host 启动，原生标签/压缩验收未完成。
- [Node 24 本地运行时升级](node24-local-runtime-upgrade.md)：macOS 本机交付记录；既有进程和 VS Code 内嵌 Node 不随 nvm alias 切换。

## 维护原则

- 本目录保留可复用的外部契约、带验证边界的实测参考和历史审计；带版本的观测不得扩写为跨版本保证。
- 插件当前行为以运行时参考及对应专题来源为准；需求和用户可见能力以 `../product-specs/` 为准，设计理由以 `../design-docs/` 为准。
- 专题文档是对应协议字段、默认值、版本差异、平台差异和验证证据的唯一详细来源。公共参考只摘要接口边界并提供可直达链接。
