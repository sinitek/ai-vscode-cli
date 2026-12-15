# Kimi Code 公共连接参数与模型覆盖

- 日期：2026-12-15
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-15
- claim_ttl：本轮任务
- handoff_to：无

## 背景

Kimi Code 原生配置允许 provider 提供共享 `base_url`、`api_key` 或 `api_key_env`，并允许单个模型设置 `base_url`、`api_key`。运行时先采用模型 URL，再回落到 provider URL；模型密钥直接覆盖 provider 凭据。当前配置页把连接字段全写入 provider，无法表达原生模型覆盖。

## 目标

让 Kimi Code 可视化编辑同时表达 provider 公共 URL/凭据与可选模型 URL/API Key 覆盖，保存为 Kimi Code 原生 TOML，留空时继承公共值。

## 范围

- Kimi Code 公共参数编辑当前模型所引用 provider 的类型、Base URL、API Key 和 API Key 环境变量。
- Kimi Code 模型参数编辑可选 `base_url` 和 `api_key`，留空即删除模型覆盖。
- 保留未知字段和现有 provider 凭据语义，覆盖值由 Kimi Code 原生优先级解析。
- 同步配置页测试与产品规格，并以本机 Kimi Code 原生 schema/实现核验字段。

## 非目标

- 不为原生 schema 不支持同一继承关系的 CLI 引入抽象或复制字段。
- 不更改 Claude、Codex、OpenCode、Grok、DSH、ZCode 或 Pi 配置行为。Pi 的 URL 覆盖已存在。
- 不读取或修改 `~/.sinitek_cli`。

## 验收标准

- [x] 公共 provider URL 和 API Key 位于 Kimi Code 公共参数区，支持 api_key_env。
- [x] 模型可选写入自身 base_url/api_key，空字段继承 provider 值，模型值优先。
- [x] TOML 源码、可视化回读和保存往返保留其余 provider、模型及隐藏字段。
- [x] 回归测试验证公共值、模型覆盖、覆盖清空和 Provider 间隔离。
- [x] Node 构建与 Kimi 配置 UI 测试通过。

## 影响面

- 代码目录：`media/config/assets/config-app-ui.js`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、本计划
- 配置与脚本：无

## 风险与缓解

- API Key 属敏感配置：继续按现有遮蔽输入与 TOML 原生存储路径处理，不把密钥写入测试日志。
- Provider 被多个模型共享：公共字段通过当前模型所引用 Provider 读取和写回，模型覆盖仅修改当前模型。

## 验证计划

- 最小相关验证：`node --test dist/test/config/kimiCodeConfigPage.test.js`
- 单元自测命令：`npm run build`；`node --test dist/test/config/kimiCodeConfigPage.test.js dist/test/config/kimiCodeConfig.test.js`
- 扩展验证：`kimi doctor config <临时 TOML>` 核验真实官方 CLI schema，临时配置置于 `~/work/tmp/20261215/`。

## 测试与清单同步

- 单元测试新增/更新：Kimi Code 可视化字段读写、覆盖继承与 Provider 隔离。
- 单元自测结果：npm run build 成功；定向运行 kimiCodeConfigPage、kimiCodeConfig 和 cliPageConfigCoverage 测试 87/87 通过。
- 失败处理记录：首次运行时隔离 worktree 缺少现有磁盘测试所需 .tmp 目录，测试夹具创建失败；将 .tmp 临时软链接到 ~/work/tmp/20261215/ 下的 scratch 目录后重跑通过，并移除软链接。
- 功能清单：已更新 Kimi Code 配置可视化能力描述。
- 相关文档同步：已更新功能清单、Kimi Code 原生字段核对及配置 ontology。

## 任务列表

- [x] 核对 Kimi Code / Pi 原生 schema，并审查其他 CLI 的连接配置形态。
- [x] 更新 Kimi Code 公共参数和模型覆盖编辑器及测试。
- [x] 验证 native TOML 与构建，更新产品规格并归档计划。

## 决策记录

- 2026-12-15：依据已安装 Kimi Code 2.8.1 schema 和 endpoint/auth resolver 实施字段；Pi 已有公共 Provider 值和模型 `baseUrl` 覆盖。未证实其他 CLI 同时具有原生 provider 继承和模型级 URL/Key 覆盖，本轮不对其做结构转换。

## 当前结论

已完成 Kimi Code 可视化实现和 87 项定向回归；官方 kimi doctor config 接受公共值与模型覆盖同时存在的合成 TOML。Ontology 校验通过。检测器未报告 UI 规则问题。未运行 VS Code Extension Development Host 或图形 Chromium 验收。
