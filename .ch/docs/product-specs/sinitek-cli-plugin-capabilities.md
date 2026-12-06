# Sinitek CLI VS Code 插件能力导航

> 本页保留产品定位、适用范围和导航。现行用户承诺、行为条件、默认值、例外、实现入口及验收标准以[功能总表](./FEATURE_INVENTORY.md)为唯一详述来源；历史计划只说明变更过程，不覆盖当前规格。

## 产品定位

携宁 CLI 助手为 VS Code 提供统一的 AI 对话工作台，通过本机 CLI 执行任务。当前接入 Codex、Claude、OpenCode、Grok、DeepSeek Harness（DSH）、Kimi Code 和 ZCode。实际模式与能力按 CLI、配置和任务场景分别受支持范围约束，不能据此推断每个 CLI 都支持相同的交互、压缩、模型管理或 Loop 能力。

对话模式包括普通 Vibe、经典 Loop 和 Loop+。Loop 将主任务与子任务协作纳入同一任务流程；Loop+ 额外提供调度、验收和恢复能力。模式入口、适用 CLI、角色配置、任务状态、派发与验收契约均以功能总表对应条目为准。

## 按能力查找现行规格

| 需要查找 | 功能总表入口 |
| --- | --- |
| 全部现行能力及逐项验收 | [当前清单](./FEATURE_INVENTORY.md#当前清单)，按功能名称查找；每项包含状态、规格来源、实现入口、验证范围和行为边界 |
| 跨功能的 Loop / Loop+ 当前契约 | [当前契约](./FEATURE_INVENTORY.md#当前清单)（搜索“当前契约”）、[Loop 与 Loop+ 总体进度](./FEATURE_INVENTORY.md#当前清单)（搜索“Loop / Loop+ 总体进度”）、[单次派发上限](./FEATURE_INVENTORY.md#当前清单)（搜索“单次派发上限”） |
| 子任务等待、恢复及失败处理 | [等待巡检](./FEATURE_INVENTORY.md#当前清单)（搜索“Loop / Loop+ 等待巡检”）、[遗留运行状态的显式继续](./FEATURE_INVENTORY.md#当前清单)（搜索“遗留运行状态的显式继续”）、[子任务失败上报](./FEATURE_INVENTORY.md#当前清单)（搜索“子任务失败上报”） |
| 上下文用量和压缩入口 | [CLI 当前上下文与压缩入口](./FEATURE_INVENTORY.md#cli-当前上下文与压缩入口) |
| 人工交互记录与提醒 | [人机交互历史](./FEATURE_INVENTORY.md#人机交互历史)、[人工交互系统提醒](./FEATURE_INVENTORY.md#人工交互系统提醒)、[通知授权与工具设置](./FEATURE_INVENTORY.md#通知授权与工具设置) |
| 会话和标签配置恢复 | [对话标签执行配置恢复](./FEATURE_INVENTORY.md#对话标签执行配置恢复) |
| 配置中心、CLI 配置与 Skills | 在[当前清单](./FEATURE_INVENTORY.md#当前清单)查找“配置中心”“配置”或具体 CLI；OpenCode 命令细节见[配置中心命令设计](../design-docs/config-center-request-commands.md) |
| 已移除能力 | 在[当前清单](./FEATURE_INVENTORY.md#当前清单)按状态 `removed` 查找；该状态用于记录下线事实，不构成现行支持承诺 |

功能总表中的验收描述是当前承诺。条目若引用运行手册或设计文档，引用文档只补充对应事实，不另行复制验收结论。验证记录中的“未覆盖”范围也应一并保留，不把单测通过扩展为未执行的真实 CLI 或宿主验收。

## 数据与配置边界

插件本地运行数据位于 `~/.sinitek_cli/`，包括设置、会话、提示词历史、Loop 任务和沟通记录等。具体文件、作用域、迁移和保留规则以功能总表对应能力及 CLI 运行时参考为准。Codex、Claude、OpenCode、Grok、DSH、Kimi Code 和 ZCode 的原生配置仍分别属于各自 CLI；插件仅在总表明确列出的配置入口内管理或应用它们。

## 维护规则

- 新增或改变用户可见能力时，在[功能总表](./FEATURE_INVENTORY.md)维护一条现行规格和验收，不在本页复制详述。
- 确有无法放入总表的独有产品规格时，先在总表添加指向该规格的具体链接，并说明分册保留理由。
- 下线能力在总表标记 `removed` 并保留必要历史记录；从本页删除已下线模式的专属说明。
- `.ch/docs/product-specs/index.md` 是本目录导航；模板见 [TEMPLATE.md](./TEMPLATE.md)。
