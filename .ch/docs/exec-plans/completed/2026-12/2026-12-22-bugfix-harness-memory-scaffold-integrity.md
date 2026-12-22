# 修复 Harness 记忆与工作区骨架初始化缺陷

- 日期：2026-12-22
- 类型：bugfix
- 关联计划：[运行时记忆隐私修复](2026-12-22-bugfix-runtime-memory-privacy.md)记录 TypeScript 隐私实现和验证，供本计划 P0 复用。
- 状态：completed
- 负责人：协作

## 背景

Harness² 调研用合成项目复现了六项已发布行为缺陷。扩展读取时剥离内联私有区块，但未执行整份记忆文档的隐私声明，已归档或被替代的内容也能进入默认召回。全新骨架生成了 39 条 observation，固定 11 条查询中有 7 条附加模板说明，共 2743 个字符。任务后提炼把否定陈述和待验证根因当作经验，TypeScript 召回漏掉含有效中文短语的长句。架构初始化提示把 Python 和 Go 项目当作 VS Code 插件。安装器把空 `.ch` 视为已安装，首次安装后立即重跑可能重复追加 `AGENTS.md`。[调研基线与复现](../../../../../docs/HARNESS2_WORKSPACE_SCAFFOLD_PROPOSAL.md)

## 目标

升级随包 `media/workspace-scaffold`，并修复现有扩展的记忆读取、自动提炼与工作区初始化链路，使仍在使用旧模板的项目也获得运行时修复。用同一组合成输入记录基线、改后结果及保护项，保留用户内容、已有设置、架构编辑确认和项目的事实来源。

P0/P1 完成后，将已经验证的通用约定保留式同步到插件仓库自身的旧 Harness。通过逐路径差异确认应同步的段落和需保留的项目事实，使用仓库已有导航、验证入口及事实来源。

## 范围

| 优先级 | 缺陷 | 实施内容 |
| --- | --- | --- |
| P0 | 整份记忆文档隐私 | 在 observation 构造前统一 TypeScript 读取与仓库 Python 索引的可见性契约，覆盖七份热区文件和 `PITFALLS.md`。处理 `private: true`、`memory_visibility: private`、`memory_visibility: no-memory` 和现有内联标签。对无效、冲突或无法解析的隐私声明保守跳过，对缺少隐私字段的旧公开文档保留兼容。将 `archived`、`superseded` 和待验证内容排除在默认提示召回外。确认扩展自产的旧索引是否有读取入口，按需失效或重建该工作区的派生物。 |
| P0 | 空模板噪音 | 将填写方法、示例和 `TODO` 从可索引热区与 `PITFALLS.md` 移到说明页，热区保留必要元数据与空结构。对存量项目仅在读取链路识别可确定的旧模板说明，保留同文件的项目事实、自定义段落和来源锚点。 |
| P1 | 自动记忆准入 | 关键词仅用于找候选。准入需要明确发生的场景、可复用措施、观察证据和可定位的安全来源。仅将合格的可复用事件写入 `EVENT_MEMORY.md`，确证且可复发的坑点走现有 `PITFALLS.md` 路径。保留现有去重、开关和隐私边界。 |
| P1 | 中文召回 | 用固定对照检查 TypeScript 的索引词元和查询词元，复用现有评分与长度预算，参考 Python 的中文二元词元扩展。覆盖短语、长句和中英混写，保持英文、数字、源码标识符、无命中与无关主题的原有边界。 |
| P1 | 架构初始化项目识别 | 以 `README.md`、工作区清单、目录和实际入口为证据构建提示。仅有扩展清单和入口证据时采用 VS Code 插件描述，从项目资料查证验证命令，信息不足或多语言时明确证据范围及未知项。保留二次确认和现有架构事实。 |
| P1 | 安装器幂等性 | 修复 `isWorkspaceHarnessInstalled` 与 `ensureWorkspaceHarnessScaffold` 的判定和写入边界。用可核对的骨架证据识别完整、缺项与未知状态，兼容无 marker 的旧安装。补齐缺项并保护既有内容，重复调用和失败重试时保持规则块、指针和忽略项稳定。 |

### 插件仓库自身 Harness 的保留式升级

以下范围以 `aa8e6a91` 为对比基线。对照 `git ls-files media/workspace-scaffold` 所列 43 个文件检查同名仓库路径，其中 6 个内容一致，35 个有差异，2 个仅在随包侧存在。先按下表确定差异的归属，实施前再核对最新合并树。

| 路径或约定 | 本仓库的处理 | 依据及依赖 |
| --- | --- | --- |
| `.ch/docs/runbooks/memory-maintenance.md`、`runbooks/README.md`、`memory/README.md`、`.ch/docs/README.md` | 本仓库尚无独立维护指南。吸收骨架的条目字段、填写示例及说明与可召回事实分离的约定，将说明集中在 runbooks 路径，并补齐上述索引的必要链接。保留仓库现有热区职责、读序和体量上限，以及 runbooks 已有 CLI、Loop、构建与排障导航。 | `a5114291` 已移动模板说明。插件索引读取七份热区和 `PITFALLS.md`，仓库 Python 索引还读取 `memory/README.md`。同步后用隔离输出确认维护示例退出两条事实召回路径，并验证导航链接。 |
| `.ch/docs/MEMORY.md`、`docs/LONG_TERM_MEMORY_DESIGN.md`、`runbooks/pitfalls/*.md` | `MEMORY.md` 已记录整文档隐私约束，设计文档已记录自动准入和安装状态。对齐指南与这些现行规则，区分已观察结果和验证计划，保留手写滚动摘要及证据来源规则。仅将仍指向旧填写示例的专题导航改向实际说明页，保留真实条目、现有锚点、归档和历史证据。 | `906fe038`、`981d8097`、`bd78456c`、`0d7c2da6` 的实现和结果。以目标仓库规则为准，核对 TypeScript 与 Python 的实际差异及旧输入兼容报告。 |
| 根 `AGENTS.md`、`.agents/skills/AGENTS.md`、`.ch/docs/exec-plans/{README,TEMPLATE}.md` 与共用 skills | 逐段核对 Tasklist、CodeGraph 触发、Ontology 来源核对、四种计划类型、月份归档、实际验证记录及保留式合并的通用约定。已有等义规则直接复用。保留本插件的简体中文、发布边界、真实宿主和跨平台测试规则。`execution-plan`、`ontology` 技能只比较通用工作流，保留仓库脚本和事实来源。 | 模板与仓库的文本差异包含各自职责。计划以本仓库 README 为单一事实来源。`codegraph/SKILL.md` 和 Ontology Python 测试文件相同，无需复制。 |
| 技能与 profiles 清单 | 随包侧继续限定 `codegraph`、`execution-plan`、`ontology` 三项。仓库保留这三项、`chromium-playwright-smoke`、`vscode-extension-host-smoke`、`memory-indexer`、`memory-recall`、`memory-consolidator`、`repo-indexer`，以及各自脚本和夹具、`.agents/profiles/`。仓库目录中按需能力的触发按各自技能规则。 | 两边的 `.agents/skills/AGENTS.md`、Git 文件清单及 `workspaceScaffoldSkillPaths.test.ts` 定义各自的分发与使用范围。 |
| `.ch/docs/ontology/`、产品清单与主题规格 | 保留 `cli-plugin-runtime.json`、现有 `harness-governance.json`、manifest、跨域工作流、稳定 ID 与 `source_refs`。只在通用规则或实际来源改变时同步对应规则与链接。保留 `FEATURE_INVENTORY.md` 的仓库功能及已合入的行为说明。 | 当前 Ontology `--status-report` 为 `ready`，随包 `project-system.json` 是占位，仓库不引入它。共享 schema 和规格 `TEMPLATE.md` 内容一致，无需复制。 |
| 项目架构、运行规则和数据文件 | 保留根 `ARCHITECTURE.md`、`.vscodeignore`、已有 `.gitignore` 或 `CLAUDE.md`，及 `.ch/docs/{TESTING,SECURITY,TOOL_POLICY}.md` 中的项目约束。保护七份真实热区、`PITFALLS.md`、历史和专题条目、`exec-plans/{active,completed}/`、迁移审计和技术债实录。同步指南时保留这些文件的正文、front matter、状态、来源和锚点。 | 模板架构和空记录面向新项目。仓库已有实际架构、测试及发布策略，真实案例可从相关规格与源文件复核。与模板一致的 active/completed `.gitkeep` 无需复制。 |
| `.ch/docs/generated/` 与本地运行数据 | 保留已跟踪的 `memory-index/`、`repo-index/`、历史 `harness-sync-manifest.json`、未跟踪的 `.local/` 及用户运行态数据。升级验证在外部临时目录产出索引。 | 按 [仓库记忆保护规则](../../../MEMORY.md#38-harness-scaffold-与记忆保护)处理。旧同步 manifest 是历史快照。安装器补缺行为以用户确认的安装入口为边界，仓库升级依靠逐段合并。 |

## 非目标

- 引入 Harness² 源码、递归执行器、研究用运行依赖、外部检索服务或新的随包技能。
- 批量迁移或覆盖既有项目、自定义规则、记忆、生成索引、历史计划和业务 Ontology，或批量清理真实用户数据。
- 改动 Loop 或 Loop+ 调度、任务验收状态、CLI 原生记忆和历史。CodeGraph 保留独立安装入口。
- [评估方案第 7 节](../../../../../docs/HARNESS2_WORKSPACE_SCAFFOLD_PROPOSAL.md#7-后续简化评估本轮只记录不实施)的目录合并、技能裁剪、历史入口延迟创建和派生物缩减留作后续评估。

## 验收标准

- [x] P0 隐私矩阵覆盖三种整文声明、内联区块、声明冲突、无效声明和缺省声明。以合成哨兵确认私有正文从 TypeScript 和 Python 索引、候选、最终 prompt、生成摘要、调试输出和测试日志中零出现。公开段落仍可命中，已归档、被替代和待验证事实不进入默认提示。用旧派生物夹具检查重新读取时的兼容边界。
- [x] P0 在新骨架和带旧说明的合成工作区执行 11 条固定查询，模板说明与 `TODO` 的追加次数为零。另在热区与 `PITFALLS.md` 放入可追溯的合成事实，确认能命中且旧说明过滤不会移除自定义正文。记忆关闭时不追加上下文。
- [x] P1 否定句、词中碰撞、空回复、单独错误码、普通成功及待验证根因均不写入已确认条目。含场景、措施、证据与来源的正例可追溯，重复处理同一输入不产生重复条目，`ROLLING_SUMMARY.md` 不发生自动写入。定向证据见下表。
- [x] P1 中文固定集覆盖两字短语、含目标词的长句、标点分隔、中英混写、英文与数字、相近但不同主题及无关查询。记录目标命中、误召回与追加字符数，预期短语和长句都能命中，原有英文命中保留，无关查询零追加，现有条数与长度预算保持有效。
- [x] P1 在 TypeScript/VS Code、普通 Node、Python、Go、多语言及缺少 manifest 的合成项目检查生成提示。项目类型和验证入口可由仓库事实查证，未确认的信息明确标为未知。拒绝架构编辑确认时不发起架构写入，接受时保留既有架构事实。
- [x] P1 覆盖空目录新装后立即重跑、空 `.ch`、部分安装、旧版无 marker、自定义或已移除 marker 的规则、CRLF 与中途失败后重试。完整安装报告准确，未知项目不误报完整，必要缺项可补齐且重复调用无额外内容差异。逐路径比对已有 `AGENTS.md`、`CLAUDE.md`、`ARCHITECTURE.md`、`.gitignore`、skills、Ontology、记忆、生成索引和 active/completed 计划，允许补充的受管块与忽略项各至多新增一次，既有用户正文和换行风格保留。定向证据见下表。
- [x] 分发骨架继续只含 `codegraph`、`execution-plan`、`ontology` 三个随包技能及中性项目模板。构建、定向回归、模板结构和 Ontology 校验通过，功能清单与实际行为一致。
- [x] 仓库旧 Harness 在 P0/P1 结果齐备后按表逐段同步。逐路径复核仅有通用规则、指南和所需引用变更，已有项目事实、真实记忆、生成索引和其它计划仍保有原内容。验证仓库与随包各自的技能清单、Ontology 引用、runbook 导航和隔离召回结果。

## 影响面

- 扩展记忆读取、生成及提交提示的入口为 `src/memory/{memoryFiles,memoryIndexer,memoryRecall,memoryConsolidator,memoryPaths,runtimeGate}.ts`、`src/promptRuntime.ts` 和 `src/extension.ts`。从 `buildWorkspaceMemoryIndex`、`buildWorkspaceMemoryRecallPack`、`persistPromptRunSummary` 追踪数据流，核对索引、上下文和任务后写入的约束。
- 骨架安装与架构初始化涉及 `src/workspaceScaffold.ts`、`src/extensionHost/modelSettings.ts` 及 `src/panelMessageHandlers/workspace.ts`。若安装状态判定改变，核对工具设置和工作区页的状态与触发入口。
- 分发模板涉及 `media/workspace-scaffold/.ch/docs/MEMORY.md`、`memory/` 和 `runbooks/PITFALLS.md`，并核对根 `AGENTS.md` 与 `ARCHITECTURE.md` 入口。仓库自身的 Python 契约核对 `.agents/skills/memory-indexer/scripts/generate_memory_index.py` 和 `.agents/skills/memory-recall/scripts/build_recall_pack.py`。

## 风险与缓解

- 隐私解析过宽会暴露正文，过严会影响旧公开文档。用同组 TypeScript/Python 夹具核对缺省、无效、冲突和状态场景，验证正反例及生成物。若后续 P1 需要回滚，独立保留已通过的 P0 隐私修复。
- 旧说明与自定义记录可能共用标题。仅过滤经夹具确认的旧样板文本，按段核对真实条目及来源。召回调参比较同一输入的命中、误召回与追加长度，维持预算。
- 用关键词猜测任务结果或项目类型会继续产生误判。分别验证否定和待查样本、技术栈冲突以及证据不足场景。AI 编辑架构继续由现有确认流程触发。
- 旧 `.ch`、手动改过的规则或写入中断容易触发重复初始化。优先复用现有安装路径和受管块约定，新增标记时兼容旧项目。用按路径的前后比对确认只补缺或按既有约定追加。保留式变更以合成副本重试和回滚，保留真实项目文件原样。

## 验证计划

1. 在 `~/work/tmp/YYYYMMDD/` 下建独立的合成工作区、运行时数据根和测试输出。复用调研的 11 条查询，若仅能取得汇总则重建同规模夹具并记录新的基线。固定查询与哨兵，在修改前后使用同一夹具记录命中、追加字符数、索引内容和文件差异。测试结束后清理专属临时目录。
2. 运行 `npm run build`，再运行 `node --test dist/test/memory/longTermMemory.test.js dist/test/memory/memoryRuntimeGate.test.js dist/test/shared/workspaceScaffoldSkillPaths.test.js dist/test/extensionHost/workspaceHarnessInitialization.test.js`。安装状态或提示接线受影响时补跑 `dist/test/core/toolSettings.test.js` 与受影响的面板消息、Webview 测试。隔离构建输出，构建与读取该输出的单测串行执行。
3. 以合成项目路径和独立输出运行 Python 索引与召回。用 `.agents/skills/memory-indexer/scripts/generate_memory_index.py --root <项目> --output-dir <输出>` 和 `.agents/skills/memory-recall/scripts/build_recall_pack.py --root <项目> --output-dir <输出> --focus <查询>` 检查同一隐私、空模板与中文正反例。在 `media/workspace-scaffold` 根执行 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 与 `--status-report`，确认占位模板有效且为 `needs-initialization`，再运行 `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`。同步仓库 Ontology 后在仓库根执行同一校验和单测。
4. 对涉及真实工作区设置、初始化二次确认或宿主提示接线的变更，在隔离的 Extension Development Host 中用合成目录和本地替身检查一次正常入口。路径夹具覆盖空格、中文、CRLF 和平台分隔符，记录实际执行的平台和未覆盖的平台。运行或集成结果单独记录实际命令、关键输出和结论。
5. 仓库升级以最后合并的 P0/P1 树为基线。逐路径检查 `git diff --name-status`、`git diff --check` 和实质内容差异，校验新增相对链接及 `source_refs`。运行仓库 Ontology 校验和对应单测，用隔离输出执行 Python 召回，检查说明排除和真实条目保留。共享行为或随包内容受到影响时重跑相应定向测试。

## 测试与清单同步

- 单元测试新增/更新：实施时扩展上列既有测试，加入隐私与模板反例、自动提炼准入、中文查询、项目识别和安装保留式重跑的回归夹具。
- 单元自测结果：复用下表的历史定向验证。所有用例数均对应各报告的源码和夹具范围，有重叠覆盖。最终组合验证见本计划末尾。
- 失败处理记录：已汇报的基线反例复现了原缺陷。隔离构建的资源布局、mock 和落盘夹具问题在各任务修正后定向复跑。准入实现将计划式验证措辞误作观察结果，修正后通过。后续失败按 `.ch/docs/TESTING.md` 分类并记录重跑。
- 功能清单：已合入的隐私、随包模板、自动准入、架构识别和安装状态均已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 的「AI 对话 / 记忆｜Harness 骨架开关与踩坑记录」条目。中文召回提交在同一文件补充了行为说明。仓库自身的指南和导航同步若仅调整开发协作方式，在升级报告记录产品清单无需改动的依据。
- 相关文档同步：已合入的改动包含 `docs/LONG_TERM_MEMORY_DESIGN.md`、`.ch/docs/MEMORY.md` 和相关 Ontology 规则。仓库升级按上表仅补实际缺项，所有受影响的事实来源和引用一并核对。

### 已合入实现与验证边界

以下核对以原工作区 `1fa6312a`、合入提交和同一经典 Loop 任务的已完成子任务报告为依据。实现合入与整个验收项通过分别记录。

| 工作 | 实施状态 | 已报告的命令及结果边界 |
| --- | --- | --- |
| P0 TypeScript / Python 索引隐私 | `906fe038`、`981d8097` 已合入。热区可见性和非活动文档过滤已落地，报告确认从公开改为受限后按当前源重建对应的隔离产物。 | TypeScript 报告 `npm run build` 和 `node --preserve-symlinks --preserve-symlinks-main --test dist/test/memory/*.test.js dist/test/extensionHost/promptRuntime.test.js dist/test/extensionHost/promptRuntimeCoreCoverage.test.js` 通过，合计 58 项，其中 24 项为隐私用例。Python `python3 -B -m unittest discover -s .agents/skills/memory-indexer/tests -p 'test_*.py' -v` 通过 2 项，覆盖 14 个生成产物和同目录重建。独立 Python 召回兼容由 `0ae8b25d` 完成，见最终验收。 |
| P0 随包模板说明分离 | `a5114291` 已合入。七份空热区及 `PITFALLS.md` 的填写说明搬入 runbooks。随后在 `51641a37` 补齐存量兼容（实际合入补丁等价提交 `34eb4e82`），使用 `cc4b6cb5` 的八份随包 Markdown 快照按文件、标题层级和完整模板块过滤旧说明，不写回用户文件。 | 在 `41aeb5a4` 上 `npm run build` 通过，`node --test` 的模板、隐私、初始化与记忆定向套件 61/61。存量兼容合入后，在 `51641a37` 上执行 `npm run build`，TypeScript 记忆、提示、隐私、中文召回、宿主和 scaffold 定向套件 84/84，根 Ontology 校验和 9 项 Python Ontology 单测通过。旧版空模板仍为 0 条 observation、0/11 追加。混合项目保留相邻自定义正文、表格记录、代码围栏、真实 PITFALLS 条目及各自源锚点，前后源文件逐字节一致。 |
| P1 自动记忆准入 | `bd78456c` 已合入。肯定场景、措施、观察结果和来源为准，重复捕获去重，证据引用来自任务回复。 | `npm run build` 与 `node --test dist/test/memory/*.test.js dist/test/shared/workspaceScaffoldSkillPaths.test.js dist/test/extensionHost/workspaceHarnessInitialization.test.js` 通过，70/70，含否定、错误码、待验证、正例和去重。该阶段定向验收项已核对。 |
| P1 中文召回 | `f62cac07` 通过 `1fa6312a` 已合入。提交包含 `memoryRecall.ts`、`memoryRecallCjk.test.ts` 和功能清单说明。 | 合入已核对，固定对照结果见最终验收。 |
| P1 架构初始化 | `5bec4a48` 已合入。按根和子项目清单提供验证候选，未知项目依事实补查，二次确认保留。 | `npm run build` 和 `node --test` 的 `architectureInitialization`、`workspaceHarnessInitialization` 与模型设置宿主夹具共 47/47，含 9 个架构初始化用例。图形宿主和模型边界见最终验收。 |
| P1 安装器幂等性 | `0d7c2da6` 已合入，整合基线为 `3e235024`。完整度检查和补缺共用逻辑，现有项目内容保留。 | 隔离 `npm run build` 及 `node --test --test-reporter=tap` 的安装器、模板、记忆、宿主、Webview 与 CodeGraph 定向套件共 397/397。含真实文件系统上的两次安装、并发与恢复夹具。根 Ontology 校验及 9 项单测通过。该阶段安装器定向验收项已核对。 |

历史集成证据主要来自 macOS 的合成项目、真实文件系统和宿主 mock。图形宿主和最终代码树的验证见最终验收。

## 任务列表

- [x] 核对 Harness² 调研和当前入口，形成 P0/P1 验收矩阵。
- [x] 合入 P0 TypeScript/Python 索引隐私过滤与随包模板分离，收录各阶段定向结果。
- [x] 合入 P1 自动记忆准入、架构项目识别和安装器幂等修复，收录定向结果与已同步事实来源。
- [x] 核对 P1 中文召回实现和功能清单已合入。
- [x] 对比仓库 Harness 和随包模板，列明保留式升级路径、保护项和依赖。
- [x] 收齐 P1 中文召回和 P0 Python 旧派生输入的实现与验证，核对存量旧说明的对照缺口及最终组合结果。
- [x] P0/P1 完成后实施仓库自身 Harness 保留式升级，补齐链接与必要的事实来源同步，验证受保护内容。

## 决策记录

- 2026-12-22：六项均为现有行为修复，归入同一 `bugfix` 计划。P0 先处理隐私判定和旧模板兼容，P1 在同一合成基线补齐其它缺陷。沿用现有测试、索引和安装入口，采用 Harness² 的同输入对照与证据归因方法。
- 2026-12-22：将本仓库旧 Harness 的保留式升级纳入同一计划，依赖 P0/P1 合并与验证结果。按现有事实来源合并通用约定，评估方案第 7 节留待独立取证。

## 最终组合验收

2026-12-22，在独立 worktree `.worktree/final-harness-integration-closeout` 验证原工作区 `master` 的代码树 `36db8085`。环境为 macOS 15.6.1 arm64、Node 24.22.2、npm 11.19.1、Python 3.12.2。构建使用独立 `dist`，复用已安装依赖。测试使用隔离 HOME、TMPDIR 与记忆输出，专用目录位于 `~/work/tmp/20261222/harness-final-r10/`。

| 验收项 | 最终证据 |
| --- | --- |
| P0 隐私和旧派生物 | Node 记忆与 prompt 回归通过，覆盖整文声明、缺省、无效或冲突元数据、非活动状态、普通和嵌套私有区块、公开代码及事实。Python 索引器 4 项和召回 3 项通过，合成哨兵覆盖索引、重建、过期的旧 consolidation 摘要、召回包与调试输出。当前源优先，公开事实、锚点及 claim 仍可召回。 |
| P0 新旧空模板 | 最终树的 `workspaceScaffoldMemoryTemplate.test.js` 对新旧空模板各运行同 11 条固定查询，均为 0 条 observation、0/11 提示追加。早期在旧模板上取得的 39 条、9/11 是同夹具对照。背景中的 7/11 是调研原有汇总，查询集不同。混合项目保留自定义正文、表格、代码围栏、经验与真实踩坑及来源锚点，关闭记忆时返回原 prompt，源文件逐字节保持。Python 空热区维持导航，规则文档仍可作为事实来源。 |
| P1 自动记忆 | `memoryConsolidator.test.js` 验证否定、词中碰撞、空回复、普通成功、单一错误码和待验证根因的拒绝，覆盖可追溯正例、去重及滚动摘要保护。 |
| P1 中文召回 | 在最终索引和提示渲染器上，用同一合成项目分别执行 `f62cac07^` 的召回实现和最终实现。5 条正向查询的目标命中由 2/5 达到 5/5。以下是渲染后的记忆块字符数（JavaScript string length）。两字短语 70 → 70、两字短语入长句 0 → 70、缓存刷新长句 0 → 75、中英混写 0 → 82、英文数字长摘要 303 → 303。标点隔断和无关查询均 0 → 0，邻近的“缓存刷写”未误入。定向回归同时验证默认六条上限，长摘要保留已有截断行为。 |
| P1 架构初始化 | 架构与宿主回归覆盖 VS Code / Node、Python、Go、多语言和未知项目，提示引用现有文件及验证命令并要求保留已知架构。复用第 3 轮 macOS 图形宿主观察，空骨架安装后进入同一工作流的架构二次确认，取消时架构文件原样且无派发。确认后的当前对话及 coding/Vibe 路由由宿主测试替身覆盖。 |
| P1 安装器与面板 | 定向回归覆盖空目录、空 `.ch`、部分安装、旧版规则、CRLF、并发及失败重试。复用 `0c9159ea` 的 macOS VS Code 1.151.0 图形宿主验证。保留本地记忆偏好为 true 时，缺项首次点击即弹确认，取消保留偏好和缺项，再次确认恢复 README 且自定义根规则字节一致，控件变为勾选且禁用，进程组退出。最终树与该提交的源码、随包资源及构建配置一致。 |
| 分发与仓库根 Harness | 归档前逐路径核对 `fe6cdc69`，根仓库只吸收维护说明及 4 处既有导航，包含记忆 README 的说明链接。该提交保留七份真实热区、PITFALLS、生成索引、项目 skills/profiles、Ontology、历史计划和随包模板。根仓库 9 项技能，随包 3 项技能，根 Ontology 为 `ready`，模板为 `needs-initialization`。复用升级前后隔离召回的 4 → 4 条相同 observation ID，以及指南仅作为导航的证据。最终树用隔离输出复核当前 Python 索引和中文召回。 |

### 命令与结果

- `npm run build` 退出 0。下列定向组合 456/456 通过，失败、取消、跳过和 TODO 均为 0。

  ```sh
  node --preserve-symlinks --preserve-symlinks-main --test --test-reporter=tap \
    dist/test/memory/*.test.js \
    dist/test/shared/{workspaceHarnessInitialization,workspaceScaffoldMemoryTemplate,workspaceScaffoldSkillPaths}.test.js \
    dist/test/extensionHost/{architectureInitialization,modelSettingsStateOwnership,promptRuntime,promptRuntimeCoreCoverage,workspaceHarnessInitialization}.test.js \
    dist/test/core/toolSettings.test.js \
    dist/test/session/sessionMessageHandlersCoreCoverage.test.js \
    dist/test/webview/{cliPageStaticRenderCoverage,clipagescriptruntimecoverage}.test.js
  ```

- `python3 -B -m unittest discover -s .agents/skills/<skill>/tests -p 'test_*.py'`，memory-indexer 4/4、memory-recall 3/3、根 Ontology 9/9。随包根重复 Ontology 测试 9/9。两处分别执行 `python3 -B .agents/skills/ontology/scripts/search_ontology.py --validate` 和 `--status-report`。事实来源指向现有规格、规则和入口。
- `python3 -B .agents/skills/memory-indexer/scripts/generate_memory_index.py --root "$PWD" --output-dir "$RUN/index"` 和 `python3 -B .agents/skills/memory-recall/scripts/build_recall_pack.py --root "$PWD" --output-dir "$RUN/recall" --focus "记忆隐私 Harness 骨架补齐"` 成功。生成 14 个索引文件、3 个召回文件，选中 1 条 observation。产物均在任务专用临时目录。
- `git merge-base --is-ancestor` 确认 `906fe038`、`981d8097`、`a5114291`、`34eb4e82`、`f8bccd3c`、`0ae8b25d`、`a2b20e2a`、`bd78456c`、`f62cac07`、`5bec4a48`、`0d7c2da6`、`fe6cdc69` 与 `0c9159ea` 均在最终树。旧模板报告记载的 `51641a37` 与实际祖先 `34eb4e82` 经 `git range-diff` 判定补丁等价。
- 归档计划、关联计划、维护文档及对应事实来源通过 Git 空白检查、`scripts/check_trailing_whitespace.js` 和相关 Markdown 本地链接检查。功能清单已记录中文召回、隐私、自动准入、骨架补缺及架构行为。方案第 7 节与 `aa8e6a91` 字节一致，仅评估简化候选，无价格、计费或付费模型概念。

### 验证边界

真实图形宿主证据限于已有 macOS 隔离开发宿主，当前文档收尾复用该范围。架构生成的实际模型调用及其最终文本、Windows/Linux 原生宿主、已安装 VSIX、正式用户环境、全仓单测和发布未执行。仓库根 Harness 的维护结论已记录在 runbook 和本计划。最终归档仅移动本计划并更新反向引用，保留真实热区、索引、Ontology、技能和其他项目事实。
