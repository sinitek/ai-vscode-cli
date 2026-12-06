# Loop+ 主调用取消诊断修复

- 日期：2026-12-07
- 类型：bugfix
- 状态：completed
- 关联计划：无
- 负责人：Codex
- owner：release_full_regression_11016
- claimed_at：2026-12-07
- claim_ttl：本次执行
- handoff_to：主审

## 目标

区分已确认取消与真正缺失响应，恢复 1.10.16 候选的全量单测和无插件错误宿主门禁。

## 范围

编排的取消观测、持久日志、回归测试、诊断 runbook/ontology；过期文档契约跟随现行事实来源。

## 非目标

不更改协议错误等级、重试与验收策略，不提交、推送或发布。

## 验收标准

- [x] initial/user 的停止与释放记录取消，不再产生 absent ERROR。
- [x] 真正 null、空白与执行异常仍保留诊断，包括错误与停止竞争。
- [x] 最小测试、正式全量、默认三轮模拟、浏览器及真实宿主通过。

## 风险与缓解

仅对未抛错且 null 的确认取消分流；补反向回归，完整审计宿主日志。

## 验证计划

- 单元自测命令：npm run build；node --test dist/test/config/kimiCodeDocContract.test.js dist/test/shared/workspaceScaffoldSkillPaths.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusDiagnostics.test.js
- 扩展验证：npm run test:unit；Python discover；verify_mac.py 默认三轮；浏览器与 Extension Development Host。

## 测试与清单同步

- 单元测试新增/更新：取消、缺失响应、错误竞争；canonical 文档与导航断言。
- 单元自测结果：4 文件 344/344；全仓 5961 项，5941 pass/20 skip/0 fail；Python 94 pass/1 Windows skip；默认三轮原生 2085/2085；浏览器双模式及真实宿主无插件 ERROR。
- 失败处理记录：审查指出三处过期文档断言、取消被误记 ERROR。
- 功能清单：无用户可见能力/流程变化，无需新增条目；观测契约同步 runbook 与 ontology。
- 相关文档同步：loop-plus-stop-diagnosis.md、cli-plugin-runtime.json。

## 任务列表

- [x] 根因与最小修复
- [x] 回归门禁与交付核验

## 决策记录

- 2026-12-07：在生产者按生命周期区分取消，保留真实错误等级；文档测试验证导航与唯一事实来源。

## 当前结论

修复与候选完整复验通过。宿主夹具另修复释放无效回复早于停止的竞态，扫描全部插件 ERROR 并保存可见界面截图。首轮失败证据和最终复验保留于 evidence/full-regression/round13；全仓 20 项 gated 原生/真实 CLI 用例跳过，未验证其它平台、真实模型与发布。
