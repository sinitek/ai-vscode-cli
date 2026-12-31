# 宿主按写入冲突选择子任务工作区

- 日期：2026-12-31
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

Vibe 委派此前跳过工作区提示，Loop / Loop+ 子任务沿用普通对话的小改动例外。开启 worktree 后，由扩展宿主判断每次子任务派发的写入冲突，只有高冲突写入强制使用独立 worktree。

## 范围与非目标

接入 Vibe 委派、经典 Loop 和 Loop+ 子任务派发及续跑。保留普通 Vibe 主对话、Loop 主任务、只读限制、调度互斥、CLI 执行根和授权边界。宿主不创建或清理工作树。

## 验收标准

- [x] 单文件写入也能因同路径、目录包含、共享冲突组或已有改动触发隔离，独立的大任务直接写当前工作区。
- [x] 只影响模型提示，开关关闭、会话复用、只读任务及原有 Git 操作授权得到覆盖。
- [x] Vibe 写入范围提示无授权作用，工作区、任务和尝试身份保持隔离。

## 影响面、风险与缓解

涉及工作区提示、Vibe 工具协议和运行时、Loop 子任务执行及对应测试。风险包括将权限范围误当写入范围、遗漏串行排队任务、误改原工作区或扩大权限。优先使用预计写入范围，保持原有调度门禁，无法按要求隔离时停止写入并报告。可回退本次提示选择及范围传递，无存储迁移。

## 验证计划与清单

执行 npm run build 和 node --test 定向测试，使用临时 Git 仓库核验状态探测。同步 FEATURE_INVENTORY、运行时设计和 ontology，执行本体校验与单测。失败按测试规范分类。

## 任务列表

- [x] 核对三种模式的 worktree 开关、冲突判断和宿主执行路径
- [x] 统一由宿主按高冲突判定子任务的工作区
- [x] 补回归测试、同步文档并验证构建

## 决策记录与当前结论

2026-12-31 在 `runPromptNow` 完成每次尝试的提示准备后，按当前工作区设置选择子任务写入规则。宿主比较同批子任务和本宿主同工作区正在执行的子任务。相同非空冲突组、相同路径、目录包含或可信工作区目标已有 Git 改动均为高冲突。Vibe 同批提案缺少预计路径时比较已核验的授权目录。仅有任务复杂、文件多或缺少 Git 证据时，不推断为高冲突。子任务复核中发现可能覆盖改动时须停写报告，不能自行更换位置。

Vibe 的 `writeFiles` 和 `conflictGroup` 提供冲突判断信息，保持原有写权限和调度。高冲突写入由宿主发出强制 worktree 指令，执行方无法在授权内隔离时须报告失败。保留原始消息和 CLI 执行根。已同步功能清单、架构、运行时设计和 `plugin.rule.worktree_task_execution`。无存储迁移或待办。

## 自测和验收记录

- `npm run build` 通过。以下定向回归在本机使用 Playwright 1.56.1、Chromium 1194 和本地 Grok 测试服务，1240 项全部通过，跳过 0 项。覆盖派发、续跑、开关、会话和权限、跨模式写入范围、临时 Git 仓库、调度及 Webview 提案。未运行全仓测试或可选 Claude 原生集成。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过 9 项，`git diff --check` 通过。

```zsh
# PLAYWRIGHT_MODULE 指向已安装的 Playwright 模块
GROK_REVIEW_TEST_EXECUTABLE="$(command -v grok)" node --test dist/test/{core/{worktreeTaskRule,workspaceSettingsStore},extensionHost/{subtaskWorkspace,promptSessionHealth,promptInteractiveRuntime,loopTaskStateMachine,loopPlusEntryRouting,loopPlusRuntimeAdmission,loopPlusRuntimeIntegration,loopPlusRuntimeWiring,loopPlusOrchestration,loopOrchestrationClassicRecovery,vibeDelegation{Capabilities,Child,Claude,Dsh,Grok,Host,NativeOptions,OpenCode,Permissions,WriteScope}},shared/writeScope,loop/{loopParallel,loopPlusScheduler,loopPlusSchedulerDependencies,loopTaskStorePersistence},vibeDelegationProtocol,vibeDelegationRuntime,webview/{cliPageStaticRenderCoverage,loopPlusModeHelp,vibeDelegation,vibeDelegationGrantIntegration}}.test.js
```

使用基于 `scripts/fixtures/loop_plus_group_continue_ui.cjs` 的本次临时驱动执行 `node "$TMPDIR/host-smoke.cjs" "$isolated_root"`。macOS 15.6.1、VS Code 1.151.0，隔离 HOME、用户数据和工作区。宿主激活当前扩展，`sinitek-cli-tools.openPanel` 打开面板，输入框可见，worktree 默认关闭，高冲突提示可显示、按 Escape 隐藏，点击开关成功。页面错误 0，宿主退出码 0，无进程残留。此次验证聚焦宿主选择和提示交付，未让真实模型创建工作树或回写项目文件。

失败分流与处理如下。

- 首轮构建的空范围类型推断错误已通过显式返回类型修正。
- 两处过期 Webview 断言按实际 worktree 提示和 Vibe 帮助更新。写入确认场景夹具明确要求等待确认，并校验预计写入路径不改变授权。
- Grok 等 VM 夹具补齐新增的宿主依赖。宿主冒烟脚本的程序化聚焦未触发键盘焦点样式，改用悬停事件核对提示。上述检查均已重跑通过。
