# Loop 子任务显式默认模型

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 目标与范围

修复 Loop / Loop+ 子任务通过群聊「切模型」选择默认后，交互宿主补入普通面板模型的问题。保留现有任务路由格式、旧记录继承、执行快照和档案变更规则，以及角色思考力度与 OpenCode variant。共享工作区已有会话迁移改动应完整保留。

## 验收与验证

- 显式默认、指定模型、普通缺省在交互入口分别得到 CLI 默认、指定模型和普通面板模型。覆盖已有子任务路由和执行快照。
- 在隔离构建目录执行 `npm run build` 和路由、交互模型相关回归，同步规格、设计与 ontology。

## 进展

已从任务路由将显式默认传入交互宿主，清除冲突模型快照并保留原有缺省继承。档案变化沿用现有重新解析规则。

## 验证结果

- 隔离工作树运行 `npm run build` 通过。
- `node --test dist/test/loop/loopModelSwitch.test.js dist/test/loop/subtaskCliRoute.test.js dist/test/loop/continueModelChoice.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/extensionHost/loopModelRouting.test.js dist/test/extensionHost/openCodePromptRunTemplate.test.js dist/test/extensionHost/subtaskCliExecution.test.js` 通过 340 项，无失败或跳过。
- ontology 结构校验和 9 项单测通过，`git diff --check` 通过。
- 规格、设计和本体已同步。验证采用合成宿主，未调用真实 CLI 或运行全仓测试。
