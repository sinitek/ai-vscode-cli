# Loop+ 管理员介入阻塞

- 日期：2026-12-01
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 目标与边界

主任务复核确认必须由管理员介入，或宿主已开启主调用却无法核实其终态时，将 `admin_required` 与暂停同次保存。仅阻止自动执行，不改变所有权、验收、手动继续或工具授权规则。旧记录、普通阻塞和经典 Loop 不变。

## 验收与验证计划

- [x] 协议区分管理员操作与模型可自行处理的事项，保留证据及恢复条件。
- [x] 巡检、冷启动与竞争提交均不会将管理员阻塞自动改回运行；显式继续成功后解除。
- [x] 运行协议、宿主、存储和群聊回归、构建与 ontology 校验，同步功能清单、设计与操作说明。

## 验证记录

- `npm run build`：通过。
- `node --test --test-reporter=dot dist/test/loop/loopBlocker.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/loop/loopTaskStorePersistence.test.js`：通过。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9 项通过；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `npm run validate:whitespace`：通过。
- 巡检保留确定的子任务结果/失联对账，但 `admin_required` 任务不调用主模型；补充要求保持待处理，显式继续提交成功后清除标记。
