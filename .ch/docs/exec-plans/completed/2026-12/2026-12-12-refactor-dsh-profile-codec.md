# DSH 档案 Codec 与模型视图重构

- 日期：2026-12-12
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Codex / Loop+
- owner：dsh-profile-codec
- claimed_at：2026-12-12

## 背景与目标

本轮结合代码和近期计划比较三个候选方向，选择 `src/cli/dshConfigModels.ts`。重构前，这个 927 行的模块同时处理 profile JSON 规范化、模型列表视图与选择、wire 值和运行时 patch YAML。重构采用 Codec 与 Adapter 分开处理档案格式和运行适配，保留原有调用契约。

## 范围

- 比较 Loop+ 编排、扩展组合根及 DSH 档案配置三个维护方向，记录未选原因。
- 实施一项 DSH profile codec/model-view 边界重构，沿用现有公开入口与既有数据及 CLI 行为。
- 更新架构导航；执行构建、所选模块直接测试及相关配置/模型选择测试。
- 最终主任务在交付验收后执行整体回归。

## 非目标

- 不修改 DSH 配置 schema、字段保留、规范化、密钥处理、runtime YAML、provider wire 或存储格式。
- 不修改配置页交互、Loop 调度、其它 CLI、发布设置及用户本地运行数据。
- 不为凑足候选数量拆分未达到收益门槛的代码。

## 验收标准

- [x] 以代码与既有计划证据比较三个方向，并说明为何本轮只实施一个。
- [x] 模块职责和 Codec/Adapter 边界清晰，已有调用方无需额外上下文即可理解。
- [x] profile 兼容、模型视图和运行时 patch 内容保持不变，既有测试与新增回归通过。
- [x] `npm run build`、定向验证及最终整体回归通过。
- [x] 维护性和性能结论引用源码/测试证据；UI 视觉审查说明适用性与未覆盖范围。

## 候选分析

| 方向 | 证据与预期维护收益 | 本轮判断 |
| --- | --- | --- |
| Loop+ orchestration | `src/extensionHost/loopPlusOrchestration.ts` 约 7558 行、CodeGraph 可见 643 个符号，拥有调度、决策和异步恢复状态；收益较高，但拆分边界跨持久化与恢复门禁，且当前文件有未提交改动，近期也刚做职责提取。 | 暂缓，先避免重入高风险边界和覆盖现有工作。 |
| Extension composition root | `src/extension.ts` 约 7547 行，承载命令、视图注册及多个 runtime 组合，存在进一步拆分空间；但它承担组合根职责，近期 `scheduledTaskExecution` 等入口刚被提取，且当前文件有未提交改动。 | 暂缓，先核对组合与行为职责，避免仅按行数继续拆分。 |
| DSH profile codec / model view | 重构前的 `src/cli/dshConfigModels.ts` 约 927 行，集中处理 profile 解析规范化、模型配置投影和 runtime YAML 编译。`.ch/docs/references/dsh-custom-provider-contract.md` 与 `plugin.rule.dsh_profile_field_partition` 记录公共字段与 `models[]` 字段分区。派发前目标源码干净，`src/test/cli/dshConfigModels.test.ts` 有直接契约测试。 | 选择此项。已有测试覆盖纯转换边界，拆分可以沿用公开入口。 |

决策辅助：`decision-model` 的 choice 结果选择 DSH profile codec（confidence 0.999953），仅作候选排序佐证；实施范围仍以源代码、事实来源和测试为准。

## 影响面与风险

- 代码：`src/cli/dshConfigModels.ts`、新增或调整的 DSH 配置转换模块、相关测试。
- 文档：`ARCHITECTURE.md` 记录两模块职责，ontology 为四个 DSH 相关条目补齐 Codec 的实现位置。产品规格仍描述现行的档案字段、操作流程和运行契约。
- 风险：规范化路径、默认值和旧 DSH reasoning 配置兼容可能因 Codec 迁移而漂移。缓解措施是保留旧 facade/导出并使用现有档案、配置页、模型选择测试。

## 验证计划

- `npm run build`
- `node --test dist/test/cli/dshConfigModels.test.js dist/test/config/dshConfig.test.js dist/test/config/configuredModelRepository.test.js dist/test/extensionHost/dshModelSelection.test.js`
- `node --test dist/test/config/dshconfigpage.test.js`
- 汇总交付后运行 `npm run test:unit`。

## 任务列表

- [x] 比较三个重构方向并确认 DSH 档案转换边界。
- [x] 实施 Codec / Adapter 职责提取并保留兼容入口。
- [x] 验证 DSH 配置契约并同步架构导航。
- [x] 完成整体回归。
- [x] 确认回归报告并归档执行计划。

## 验收结论

`lp2-dsh-profile-codec` 已通过并行验收。`dshProfileDocument.ts` 集中处理 JSON 解析、校验、规范化与序列化。`dshConfigModels.ts` 通过具名重导出保留兼容入口，并承接模型选择、wire 适配和 patch YAML。首轮验收发现的两个未使用副本已删除，`interpretDshSelection` 和 `quoteYaml` 各保留一个定义。源码复核确认转换路径沿用一次 Codec 调用，性能结论限于静态检查。交付涉及配置转换、定向测试与文档，视觉、键盘和窄屏验收不适用，配置页用例覆盖配置兼容性。

返工交付的 `npm run build` 和 `git diff --check` 均退出 0。验证计划中的两组定向测试分别通过 44 项和 10 项，均无失败或跳过。

`dsh-profile-regression` 在验收后的隔离工作区执行 `npm run test:unit`，完成标准构建和完整 `dist/test` 回归。共 6405 项，6384 通过、21 跳过、0 失败、0 取消，退出码 0。日志包含 Codec 与兼容入口一致性、DSH 档案 JSON 和 patch YAML 用例。真实 DSH 进程和用户配置目录在本次自动化验证范围之外。

Ontology 的 `search_ontology.py --validate` 退出 0，`python3 -B -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过 9 项。新增的路径和代码锚点均核对存在。
