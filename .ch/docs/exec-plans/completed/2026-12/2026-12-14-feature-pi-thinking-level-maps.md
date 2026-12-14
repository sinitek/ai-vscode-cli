# Pi 思考力度映射与面板能力对齐

- 日期：2026-12-14
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

Pi 1.10.0 RPC 实测表明，未配置 `thinkingLevelMap` 时 `set_thinking_level` 对 `xhigh` 和 `max` 返回成功但把实际状态降为 `high`；写入相同值映射后两档均正确保留。当前配置中心无映射编辑入口，而产品规格和 ontology 明确限制高档能力，需要随本需求修正。

## 目标

保存 Pi 档案时强制所有已配置自定义模型及内置模型 override 的 `xhigh`、`max` 映射分别为同名 provider 值。运行与面板读取也对继承自用户 Pi Agent 的模型映射做相同处理，使未显式配置模型档案的 Pi 会话同样能准确应用档位。

## 范围

- Pi 档案保存规范化。
- Pi 有效模型配置读取与运行时隔离 Agent 配置。
- 回归测试、产品规格、ontology 更新。

## 非目标

- 不修改用户原始 `~/.pi/agent` 文件。
- 不为 `reasoning: false` 的模型伪造思考能力；仍以 Pi RPC 对实际模型广告的档位为准。
- 不修改 Pi UI 增加映射编辑表单，不改其它 CLI。

## 验收标准

- [x] 保存自定义模型与 `modelOverrides` 时，精确覆盖 `xhigh`、`max` 并保留其它已有映射值。
- [x] 无配置档案或继承用户 Agent 模型时，Pi 运行目录及面板模型解析也使用同一映射，且不写回用户原始 Agent 文件。
- [x] Pi 1.10.0 RPC 验证：无映射时高两档降到 high，有映射时正确应用 xhigh/max。
- [x] 产品规格、ontology 和回归测试反映新行为；`npm run build` 成功。

## 影响面

- 代码目录：`src/config/`、`src/test/config/`
- 文档目录：`.ch/docs/product-specs/`、`.ch/docs/ontology/`、`.ch/docs/design-docs/`
- 配置与脚本：不修改插件外部配置；运行时生成隔离 Pi Agent 模型配置。

## 风险与缓解

- 风险：provider 可能不接受 `xhigh`/`max`，导致上游请求失败。
- 缓解：按明确需求为每个模型写入映射；`reasoning: false` 仍不开放档位，面板读取启动后 Pi 原生 RPC 公告并以确认结果为准。
- 风险：继承模型若仍走原 Agent 配置，RPC 会静默降级。
- 缓解：对有效继承配置创建 Pi 已有的隔离 Agent 修订目录；不改写原始用户文件。

## 验证计划

- 最小相关验证：`node --test dist/test/config/configService.test.js dist/test/config/piConfig.test.js dist/test/config/piConfigPage.test.js`（77/77 通过）。
- 扩展验证：`npm run build`（通过）；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`（通过）；`git diff --check`（通过）。
- Pi 1.10.0 隔离 RPC 实测确认：无映射时 `xhigh`/`max` 状态回落到 `high`；写入同名映射后原生公告与回读正确显示 `xhigh`/`max`。这验证 Pi 档位配置行为，不代表远端 provider 实际执行能力已验证。

## 测试与清单同步

- 单元测试新增/更新：验证保存映射、内置 override 映射、有效继承配置与非 reasoning 能力保持。
- 单元自测结果：`npm run build` 成功；三份配置单测 77/77 通过；Ontology 校验通过。
- 失败处理记录：首次运行发现一个可视化页面测试只验证原生草稿回传、不经过宿主保存规范化；恢复其原有 UI 边界断言，并在 ConfigService 单测覆盖实际落盘行为后，全量定向回归通过。
- 功能清单：已同步 Pi 保存映射、继承配置隔离覆盖及原生实际公告边界。
- 相关文档同步：已更新配置档案/运行时设计、CLI runtime reference 和 ontology。

## 任务列表

- [x] 核对 Pi 原生配置语义并通过 RPC 复现静默降档
- [x] 实现保存与继承运行时映射
- [x] 补充测试、更新产品规格和 ontology
- [x] 运行验证并完成归档

## 决策记录

- 2026-12-14：Pi 没有映射时可接受 `set_thinking_level` 命令但将 `xhigh`/`max` 静默降到 `high`，因此保存映射；为覆盖用户继承模型，同时运行前对有效模型配置作隔离规范化。

## 当前结论

已完成 RPC 事实验证、Pi 档案保存规范化和继承模型隔离运行时投影；覆盖保存 JSON、model override、面板模型解析、无档案默认 Agent、保留其他映射以及不改写用户源文件。三份定向配置测试 77/77 通过，build 和 ontology 校验通过。未验证远端 provider 实际执行能力及 Extension Development Host 面板链路。
