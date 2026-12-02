# Loop+ 同批后续任务的验收覆盖

- 日期：2026-12-01
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景

主任务 JSON 已正常返回，但宿主可能因 state.accept.remaining_goal_uncovered 整批拒绝并在原会话重试，造成有效验收和后续派发未落地。用户提供的记录对应四个冻结验收事件、五个通过项后续任务。

## 目标

让已通过项在同一 accept 决策中创建的 reviews[].subtaskIds 任务可作为剩余需求覆盖。真正失效的覆盖引用只需重新评估，不得使同一 JSON 的有效验收与派发丢失。

## 范围与非目标

- 核对宿主对 covered 引用的实时调度校验，并维持 helper / parser 的既有事件关联规则。
- 过期条目标记为待复核并写入 nextStepPlan，后续由主任务依据最新快照重新安排。
- 不改变冻结验收 FIFO、failed 返工、依赖及权限校验。
- 不重写未修改字段导致的 parser 拒绝，也不修改 Codex review provider。
- 实际事件中的四条验收均无冲突；不对多个 review 事件的冲突处理引入新的队列语义。

## 验收标准

- [x] 同一 accept 中通过项创建的后续任务可被其 covered 引用，不触发整批协议重试。
- [x] 过期覆盖引用不会阻断有效验收或派发，且对应需求能在下一次主任务请求中复核。
- [x] 冻结事件顺序、验收回执和后续任务均只提交一次。
- [x] 同步运行设计、功能清单、诊断手册与 ontology。

## 影响面

- 代码目录：src/extensionHost/loopPlusOrchestration.ts、src/test/extensionHost/loopPlusOrchestration.test.ts
- 文档目录：.ch/docs/design-docs/、.ch/docs/product-specs/、.ch/docs/runbooks/、.ch/docs/ontology/
- 配置与脚本：无

## 风险与缓解

- 风险：将无效引用当作有效覆盖会遗漏尚未完成需求。
- 缓解：仅通过当前有效队列或同一 accept 中通过事件创建的任务满足覆盖校验。其余引用改为待复核，保留需求内容，加入 nextStepPlan，并记录仅含数量的诊断。

## 验证计划与结果

- npm run build：通过。
- 定向回归：node --test --test-name-pattern='takes valid rows|a stale coverage reference' dist/test/extensionHost/loopPlusOrchestration.test.js，3/3 通过。
- Loop+ 编排完整回归：node --test dist/test/extensionHost/loopPlusOrchestration.test.js，295/295 通过。
- 决策与 helper 回归：node --test dist/test/loop/loopPlusDecision.test.js dist/test/loop/loopPlusDecisionHelper.test.js，73/73 通过。
- Ontology：python3 .agents/skills/ontology/scripts/search_ontology.py --validate 与 ontology 单元测试，9/9 通过。
- python3 verify_mac.py --report "$PWD/.tmp/loop-plus-follow-up-coverage-verification.json"：构建通过，回归套件 1869/1870 通过。唯一失败是既有 Codex review provider 测试断言。Codex review binding reuses a fresh identity and discards expired credentials after refresh failure 在 src/test/interactive/codexRunnerLifecycle.test.ts 预期没有 provider-unavailable，而已修改的 src/interactive/codexRunnerCore.ts 实际发出了该诊断。单独运行该测试文件得到同一失败。两个文件均不属于本计划改动。由于统一入口在此回归失败后退出，三轮 runner handoff 未执行。未修改无关 Codex provider 代码。
- git diff --check：通过。

## 文档同步

- Loop+ 调度设计和功能清单说明同轮后续任务属于有效覆盖，真正过期的引用会进入下一步复核。
- 停止诊断手册记录旧版拒绝日志的判读方式和当前诊断事件。
- Ontology 对应容量感知调度规则同步上述覆盖契约。

## 当前结论

已修复提供记录中的实际根因并完成相关回归。有效 JSON 的四项验收和五个后续任务在回归中全部落地；过期覆盖条目随决策继续执行并触发下一轮复核。仓库统一 macOS 验收受一项不相关的既有 provider 诊断断言失败影响，结果和原因已在上方记录。
