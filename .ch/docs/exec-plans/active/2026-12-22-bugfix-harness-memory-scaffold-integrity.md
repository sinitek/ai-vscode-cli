# 修复 Harness 记忆与工作区骨架初始化缺陷

- 日期：2026-12-22
- 类型：bugfix
- 关联计划：无
- 状态：draft
- 负责人：协作

## 背景

Harness² 调研用合成项目复现了六项已发布行为缺陷。扩展读取时剥离内联私有区块，但未执行整份记忆文档的隐私声明，已归档或被替代的内容也能进入默认召回。全新骨架生成了 39 条 observation，固定 11 条查询中有 7 条附加模板说明，共 2743 个字符。任务后提炼把否定陈述和待验证根因当作经验，TypeScript 召回漏掉含有效中文短语的长句。架构初始化提示把 Python 和 Go 项目当作 VS Code 插件。安装器把空 `.ch` 视为已安装，首次安装后立即重跑可能重复追加 `AGENTS.md`。[调研基线与复现](../../../../docs/HARNESS2_WORKSPACE_SCAFFOLD_PROPOSAL.md)

## 目标

升级随包 `media/workspace-scaffold`，并修复现有扩展的记忆读取、自动提炼与工作区初始化链路，使仍在使用旧模板的项目也获得运行时修复。用同一组合成输入记录基线、改后结果及保护项，保留用户内容、已有设置、架构编辑确认和项目的事实来源。

## 范围

| 优先级 | 缺陷 | 实施内容 |
| --- | --- | --- |
| P0 | 整份记忆文档隐私 | 在 observation 构造前统一 TypeScript 读取与仓库 Python 索引的可见性契约，覆盖七份热区文件和 `PITFALLS.md`。处理 `private: true`、`memory_visibility: private`、`memory_visibility: no-memory` 和现有内联标签。对无效、冲突或无法解析的隐私声明保守跳过，对缺少隐私字段的旧公开文档保留兼容。将 `archived`、`superseded` 和待验证内容排除在默认提示召回外。确认扩展自产的旧索引是否有读取入口，按需失效或重建该工作区的派生物。 |
| P0 | 空模板噪音 | 将填写方法、示例和 `TODO` 从可索引热区与 `PITFALLS.md` 移到说明页，热区保留必要元数据与空结构。对存量项目仅在读取链路识别可确定的旧模板说明，保留同文件的项目事实、自定义段落和来源锚点。 |
| P1 | 自动记忆准入 | 关键词仅用于找候选。准入需要明确发生的场景、可复用措施、观察证据和可定位的安全来源。仅将合格的可复用事件写入 `EVENT_MEMORY.md`，确证且可复发的坑点走现有 `PITFALLS.md` 路径。保留现有去重、开关和隐私边界。 |
| P1 | 中文召回 | 用固定对照检查 TypeScript 的索引词元和查询词元，复用现有评分与长度预算，参考 Python 的中文二元词元扩展。覆盖短语、长句和中英混写，保持英文、数字、源码标识符、无命中与无关主题的原有边界。 |
| P1 | 架构初始化项目识别 | 以 `README.md`、工作区清单、目录和实际入口为证据构建提示。仅有扩展清单和入口证据时采用 VS Code 插件描述，从项目资料查证验证命令，信息不足或多语言时明确证据范围及未知项。保留二次确认和现有架构事实。 |
| P1 | 安装器幂等性 | 修复 `isWorkspaceHarnessInstalled` 与 `ensureWorkspaceHarnessScaffold` 的判定和写入边界。用可核对的骨架证据识别完整、缺项与未知状态，兼容无 marker 的旧安装。补齐缺项并保护既有内容，重复调用和失败重试时保持规则块、指针和忽略项稳定。 |

## 非目标

- 引入 Harness² 源码、递归执行器、研究用运行依赖、外部检索服务或新的随包技能。
- 批量迁移或覆盖既有项目、自定义规则、记忆、生成索引、历史计划和业务 Ontology，或批量清理真实用户数据。
- 改动 Loop 或 Loop+ 调度、任务验收状态、CLI 原生记忆和历史。CodeGraph 保留独立安装入口。

## 验收标准

- [ ] P0 隐私矩阵覆盖三种整文声明、内联区块、声明冲突、无效声明和缺省声明。以合成哨兵确认私有正文从 TypeScript 和 Python 索引、候选、最终 prompt、生成摘要、调试输出和测试日志中零出现。公开段落仍可命中，已归档、被替代和待验证事实不进入默认提示。用旧派生物夹具检查重新读取时的兼容边界。
- [ ] P0 在新骨架和带旧说明的合成工作区执行 11 条固定查询，模板说明与 `TODO` 的追加次数为零。另在热区与 `PITFALLS.md` 放入可追溯的合成事实，确认能命中且旧说明过滤不会移除自定义正文。记忆关闭时不追加上下文。
- [ ] P1 否定句、词中碰撞、空回复、单独错误码、普通成功及待验证根因均不写入已确认条目。含场景、措施、证据与来源的正例可追溯，重复处理同一输入不产生重复条目，`ROLLING_SUMMARY.md` 不发生自动写入。
- [ ] P1 中文固定集覆盖两字短语、含目标词的长句、标点分隔、中英混写、英文与数字、相近但不同主题及无关查询。记录目标命中、误召回与追加字符数，预期短语和长句都能命中，原有英文命中保留，无关查询零追加，现有条数与长度预算保持有效。
- [ ] P1 在 TypeScript/VS Code、普通 Node、Python、Go、多语言及缺少 manifest 的合成项目检查生成提示。项目类型和验证入口可由仓库事实查证，未确认的信息明确标为未知。拒绝架构编辑确认时不发起架构写入，接受时保留既有架构事实。
- [ ] P1 覆盖空目录新装后立即重跑、空 `.ch`、部分安装、旧版无 marker、自定义或已移除 marker 的规则、CRLF 与中途失败后重试。完整安装报告准确，未知项目不误报完整，必要缺项可补齐且重复调用无额外内容差异。逐路径比对已有 `AGENTS.md`、`CLAUDE.md`、`ARCHITECTURE.md`、`.gitignore`、skills、Ontology、记忆、生成索引和 active/completed 计划，允许补充的受管块与忽略项各至多新增一次，既有用户正文和换行风格保留。
- [ ] 分发骨架继续只含 `codegraph`、`execution-plan`、`ontology` 三个随包技能及中性项目模板。构建、定向回归、模板结构和 Ontology 校验通过，功能清单与实际行为一致。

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

## 测试与清单同步

- 单元测试新增/更新：实施时扩展上列既有测试，加入隐私与模板反例、自动提炼准入、中文查询、项目识别和安装保留式重跑的回归夹具。
- 单元自测结果：当前交付为执行计划，构建、运行时单测、宿主和平台验证安排在实现阶段。调研结果作为基线，候选实现使用相同输入复核。
- 失败处理记录：实施时按 `.ch/docs/TESTING.md` 区分实现、断言、夹具、环境、历史和范围外失败。记录修复动作、定向重跑和覆盖限制。
- 功能清单：需要随实现更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 的「AI 对话 / 记忆｜Harness 骨架开关与踩坑记录」条目，改写 `.ch` 即已安装的既有描述，补充隐私与默认召回、写入准入、架构项目识别和保留式重跑的实际行为。
- 相关文档同步：核对 `docs/LONG_TERM_MEMORY_DESIGN.md`、`.ch/docs/MEMORY.md` 与其 scaffold 对应文档、架构和本地开发手册。可见范围、写入准入或安装状态语义变更时同步 `.ch/docs/ontology/` 的相关规则和 `source_refs`。项目热区内容继续按现有保留式规则维护。

## 任务列表

- [x] 核对 Harness² 调研和当前入口，形成 P0/P1 验收矩阵。
- [ ] 固定合成基线，实施 P0 隐私判定和空模板修复并运行最小回归。
- [ ] 实施 P1 自动记忆准入和中文召回并对照 P0 保护项。
- [ ] 实施 P1 项目识别、安装状态和幂等修复，更新随包骨架。
- [ ] 同步功能清单、记忆规范和 Ontology，执行定向构建、回归和必要的宿主验证。

## 决策记录

- 2026-12-22：六项均为现有行为修复，归入同一 `bugfix` 计划。P0 先处理隐私判定和旧模板兼容，P1 在同一合成基线补齐其它缺陷。沿用现有测试、索引和安装入口，采用 Harness² 的同输入对照与证据归因方法。

## 当前结论

计划处于 `draft`，已核对调研基线、源文件入口和测试契约。下一步在隔离合成项目固定 P0 隐私哨兵与 11 条查询，核对旧生成物的实际消费路径，随后修改 TypeScript 读取链路与随包模板，并以同组数据核对 Python 索引。P1 实施时需用夹具确定无 marker 的旧完整安装判定和中文候选的评分取舍，分别记录兼容性与误召回证据。
