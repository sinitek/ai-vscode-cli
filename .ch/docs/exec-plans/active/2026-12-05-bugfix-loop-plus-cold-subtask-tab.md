# Loop+ 冷启动续接原子任务标签

- 日期：2026-12-05
- 类型：bugfix
- 状态：in-progress
- 负责人：Codex
- 关联计划：无

## 背景与目标

普通 Loop+ 在恢复父任务时把失联的开放执行送入待验收，即使面板已恢复对应的子任务标签。目标是在原标签与会话上继续未结束的同一次执行，并沿既有汇报和验收链路收尾。

## 范围与验收

- 后续 attempt 在唯一匹配的空闲恢复标签和兼容会话运行。
- 活动、歧义或身份不匹配的标签不被接管，按现有路径新建。完成回执、所有权、手动中止和恢复时间窗口保持原流程。
- 涉及扩展宿主的冷恢复、标签绑定、相应回归与功能清单；经典 Loop 的实现沿用现状。

## 风险与验证

主要风险是把旧标签或已结束的执行当成可续跑。沿用兼容会话和唯一空闲标签，执行由新的 attempt ID 标识。用重建宿主、已有回执、身份变化和重复巡检覆盖。同步恢复设计、功能清单和 ontology。

## 验证结果

- 最新主工作树的 `npm run build` 失败，错误位于进行中的进度核算改动：`loopPlusDecision.ts` 有重复声明、变量重声明及参数个数不匹配，`loopPlusProtocolDiagnostics.ts` 缺少新增诊断键。此失败不由本计划改动引起，未修改该工作流文件。
- 为隔离上述编译错误，在 detached worktree `HEAD` 上仅应用本计划的五个源码/测试文件差异后执行 `npm run build`：通过。
- 同一隔离 worktree 执行 `node --test dist/test/session/sessionTabCliSwitch.test.js`：45 项通过，覆盖匹配标签复用及活动、身份不匹配、候选重复时拒绝接管。
- 同一隔离 worktree 执行 `node --test dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`：103 项通过，覆盖兼容会话继续执行时向标签创建端传递复用要求。
- node --test dist/test/extensionHost/loopCrashRecovery.test.js：13 项通过。
- npm run verify:loop-plus：退出码 0。报告 passed=true，隔离回归含标签复用和 Loop+ 运行集成文件，三轮默认源码验证、runner handoff 与资源清理通过；报告 fullyVerified=false，Windows 平台仍待本机验证。
- python3 .agents/skills/ontology/scripts/search_ontology.py --validate：通过。Ontology 单测 9 项通过。
- 隔离 worktree 中 `git diff --check`：通过。
- 未使用真实任务、用户会话或模型。本轮未执行 Windows 原生验证。
- 未启动 Extension Development Host。改动不涉及 activation 或面板渲染，现有定向测试覆盖了标签选择和 Loop+ adapter 传递。通用面板冒烟不能验证冷启动后的标签复用。

## 当前进度

- Loop+ 在沿用兼容会话启动新 attempt 时复用唯一匹配的空闲原标签；身份不符、候选不唯一、不可读或仍忙碌时创建新标签。
- 更新崩溃恢复设计、功能清单和 Loop+ 等待巡检 ontology 规则。
- 标签续接差异在 macOS 隔离 worktree 中构建与定向回归通过。主工作树当前构建被独立的进度核算改动阻断，Windows 原生验收未完成。
- 下一步：进度核算改动完成后，在主工作树重跑 `npm run build` 与 `npm run verify:loop-plus`；在 Windows 本机对相同源码运行 `npm run verify:loop-plus` 并保存报告。验证完成后再将计划标为 completed 并归档。
