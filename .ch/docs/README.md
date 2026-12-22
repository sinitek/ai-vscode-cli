# 文档系统总览

这里是仓库工程文档的导航入口。先按任务类型进入唯一事实来源，再按需展开专题；不要在多个索引重复维护同一份目录。

## 默认入口

- 仓库规则与协作边界：根级 `AGENTS.md`。
- 测试与单元自测：[`TESTING.md`](TESTING.md)；工具风险边界：[`TOOL_POLICY.md`](TOOL_POLICY.md)；安全基线：[`SECURITY.md`](SECURITY.md)。
- 产品能力与验收：[`product-specs/FEATURE_INVENTORY.md`](product-specs/FEATURE_INVENTORY.md) 是当前用户行为、条件、默认值、例外和验收的唯一事实来源；产品定位与导航见 [`product-specs/sinitek-cli-plugin-capabilities.md`](product-specs/sinitek-cli-plugin-capabilities.md)，目录职责见 [`product-specs/index.md`](product-specs/index.md)。
- 设计专题：[`design-docs/index.md`](design-docs/index.md) 汇总全部 15 份专题；新设计按索引中的边界和相邻文档组织。本目录当前没有 `TEMPLATE.md` 或 `core-beliefs.md`。
- CLI 运行事实：[`references/index.md`](references/index.md) 是参考资料导航；[CLI 接入参考](references/cli-runtime-reference.md)记录当前支持矩阵和公共运行时契约，协议/版本专题从参考索引进入。
- 执行计划与收尾：[`exec-plans/README.md`](exec-plans/README.md)；计划模板：[`exec-plans/TEMPLATE.md`](exec-plans/TEMPLATE.md)。
- 记忆规则与优先召回：[`MEMORY.md`](MEMORY.md)；记忆热区说明：[`memory/README.md`](memory/README.md)；填写字段与示例见[热区记忆维护指南](runbooks/memory-maintenance.md)。
- 运行、发布与排障：[`runbooks/README.md`](runbooks/README.md)；真实踩坑按症状查 [`runbooks/PITFALLS.md`](runbooks/PITFALLS.md)。
- ToB / 前端体验入口：[`FRONTEND.md`](FRONTEND.md)；用户可见行为和验收仍登记在功能总表。
- AI 开发业务本体：[`ontology/README.md`](ontology/README.md)，用于业务语义导航，不替代产品规格、设计、代码或测试。

## 按需资料

- Loop+ 等主题的验证计划、执行与归档规则见 `exec-plans/README.md`；迁移审计（存在时）位于 `exec-plans/migrations/`，不作为计划正文或状态来源。
- CLI 上下文计量与压缩证据、外部规范对齐及历史验证见 [`references/index.md`](references/index.md)。带版本和日期的观测仅适用于其记录环境，不构成跨版本保证。
- `.ch/docs/generated/` 下的导航与召回文件由对应 skill 生成，属于可重建索引，不是原始事实来源。
- `media/workspace-scaffold/` 是业务中性的模板；同步到本仓库时，项目事实、记忆热区、生成索引和执行计划以当前仓库为准。

## 使用原则

- 先读索引和对应主题的事实来源；只展开当前任务所需材料。
- 产品规格记录系统现在对用户承诺什么；设计文档记录实现边界和取舍；执行计划记录一次变更过程；runbook 记录操作与排障步骤；memory 提供优先召回入口。
- 同一事实只维护一个主要来源。其它文档使用链接，不复制另一份规格或验证结论。
- 轻量任务只启用相关入口和必要 skill；跨阶段或有明显风险的工作再使用执行计划或生成索引。
