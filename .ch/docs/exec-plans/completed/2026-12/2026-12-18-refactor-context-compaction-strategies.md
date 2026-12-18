# 上下文压缩策略拆分

- 日期 2026-12-18
- 类型 refactor
- 状态 completed
- 负责人 refactor-context-compaction

## 背景与目标

R1-A1 对比上下文压缩、交互回合编排、OpenCode one-shot/parallel 适配的维护成本与抽取风险。R1-A2 利用上下文压缩现有 Strategy 和 registry 边界，让每种 CLI 的协议处理和会话约束可独立查阅。

## 范围与模块边界

- `src/contextCompactionRunner.ts` 保留现有公共入口、显式且穷尽的 registry、共享运行准备和停止、超时、状态、持久化及日志生命周期。
- `src/contextCompaction/types.ts` 提供依赖、准备结果与策略契约，只通过类型导入引用外部模块。`withActiveRunner.ts` 集中交互 runner 的 begin/end 配对。
- `codex.ts` 持有 thread compaction 及配置、复用与映射处理。`claude.ts` 持有原生及摘要回退流程，并与摘要和引导提示词辅助函数放在一起。
- `openCode.ts` 管理原生斜杠命令的进程、输出判定与会话采纳。`grok.ts` 和 `kimi.ts` 按各自的原生协议核对完成信号及会话。Kimi 还需核实 Tab 和 runner 的归属后再上报用量。
- `zcode.ts` 持有 disposal barrier、恢复及原生结果处理。`pi.ts` 持有 Tab、运行、配置、runner、原生会话路径、cwd、busy 和 abort 检查。
- `gemini.ts` 持有既有 Gemini 辅助 API。由兼容入口具名导出，与策略 registry 独立。
- [运行时设计](../../../design-docs/vscode-cli-extension-runtime.md#上下文压缩运行时)记录各模块职责。CLI 支持、调用方路径、会话及用户行为沿用当前契约。

## 验收标准与影响面

- [x] 七种 CLI 策略各有一处实现，既有执行策略只通过一份类型安全的 registry 选择，手动和自动压缩入口、DSH 拒绝及 Gemini 辅助 API 保持兼容。
- [x] 迁移前后策略和共享生命周期实现逐一核对。原生完成信号、退出和取消的处理顺序及会话归属校验保持一致。
- [x] 检视两份现有核心测试，补覆盖 Pi 自动压缩及执行目录、会话归属和忙状态，以及 ZCode 的 `already_running` 用例。
- [x] 同步运行时设计文档。将本体中 Pi 和 Kimi 的实现引用分别指向 `pi.ts#executePiContextCompaction` 和 `kimi.ts#executeKimiContextCompaction`。用户可见行为和验收标准保持不变，功能清单无需调整。

## 风险与验证

各 CLI 的取消语义与成功信号不同。移动函数时保留现有执行顺序和清理点，尤其核对 Pi 在异步查找后再次检查归属、Grok 和 Kimi 的原生会话确认、ZCode 在 runner 内等候同会话终态。类型引用单向，兼容入口仅具名导出。若来源有并发修改，写入前重读并按作用区保留。

源码比对确认 45 个顶层声明在忽略抽取所需的 `export` 修饰符后内容一致，兼容入口保留 16 个具名导出。七种策略都有唯一实现，模块间导入路径有效且无环。入口由 1,409 行缩至 321 行，含抽出模块共 1,479 行。维护某个 CLI 的协议时可以直接定位对应文件，修改共用的超时或清理策略时只需要查看入口。

### 整体回归

在 macOS 15.6.1 arm64、Node 24.22.2、npm 11.19.1 上使用包含新模块的隔离工作区副本。首次外层 zsh 脚本误用只读变量 `status`，测试尚未启动。修正退出码变量后重新构建，TypeScript 编译和提示规则版本一致性检查通过。以下四组测试串行使用重建产物。

```sh
npm run build
node --test dist/test/core/contextCompactionRunner.test.js dist/test/core/piContextCompaction.test.js
node --test dist/test/cli/cliExecutionPolicy.test.js dist/test/cli/dshConfigModels.test.js dist/test/extensionHost/piContextCompactionCommand.test.js dist/test/loop/loopMainAutoCompact.test.js dist/test/loop/loopSubtaskAutoCompact.test.js
node --test --test-name-pattern='[Cc]ompact|压缩' dist/test/extensionHost/openCodePromptRunTemplate.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/interactive/grokRunner.test.js dist/test/interactive/kimiRunner.test.js dist/test/interactive/zcodeRunner.test.js dist/test/interactive/piRunner.test.js
node --test --test-name-pattern='^Interactive host settles a long Pi turn \((end|prompt-stopped|prompt-failed|subtask|stopped-subtask|stale-subtask)\)$|^host routes Grok context to its tab and accepts late snapshots only for the retained session$' dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/interactive/grokRunner.test.js
```

| 范围 | 通过数 | 关键观察 |
| --- | ---: | --- |
| 核心策略与 Pi | 97 | 七种 CLI 选路、停止、超时和回退均通过。Pi 配置变化、原生身份不符或会话忙时拒绝压缩。 |
| CLI 资格、命令和自动压缩 | 41 | DSH 拒绝、Pi 命令反馈及 Loop 主子任务触发条件符合原有约定。 |
| 宿主与协议终态 | 82 | ZCode 在 `already_running` 后等待同会话完成。子任务失败反馈留在对应 Tab。 |
| 按名称补跑 | 7 | Pi 长回合六个终态和 Grok 迟到用量的会话归属通过。 |

定向回归合计 227 项通过，失败、取消、跳过和 TODO 均为 0。另执行 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过 9 项。两处本体引用均核对到实际函数定义及注册项。

验证使用模拟协议及宿主消息。Gemini 辅助函数经过源码比对和编译，未单独运行。未执行全仓测试、真实 CLI 或模型调用、图形宿主与浏览器实测、Windows 或 Linux 原生运行及性能基准。

## 当前进展

- [x] 核对候选、目标源码、策略边界与现有断言
- [x] 拆分策略并补最小回归用例
- [x] 核对差异、同步架构事实并记录本轮证据
- [x] 完成整体回归，核对本体及专项审查结果

## 决策记录

1. 上下文压缩已有类型安全的策略注册表。七种 CLI 的协议可独立迁移，共享生命周期容易对照验证，优先实施。
2. OpenCode 的单次与并行运行已共用尝试和重试模板，仍可抽取重复的流和进程适配逻辑。两种运行的状态归属和超时机制不同，本轮保留原实现。
3. 交互回合可独立封装消息持久化与收尾。异步写入与切换会话、停止和重试紧密关联，本轮保留原实现。
