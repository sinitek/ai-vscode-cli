# Harness² 与 `media/workspace-scaffold` 评估方案

2026-12-22 · 方案稿。对照携宁 CLI `bf94afbe` 和 [Google Research Harness² `6868817`][upstream]。本文记录调研结论与建议，不代表已经批准或实施运行时、模板和安装流程变更。

## 1. 结论

**保留现有工作区骨架的职责、目录和三个随包技能。先修复已复现的记忆隐私与空模板召回问题，再处理记忆准入、项目类型判断和安装器边界。** 从 Harness² 借鉴可核验的提案、对照、结构校验和证据归因方法，不接入它的递归执行框架。

| 优先级 | 建议处理 | 预期收益 | 通过条件 |
| --- | --- | --- | --- |
| P0 | 统一整份记忆文档的隐私判定，分离模板说明和可召回事实 | 私有正文不进入插件索引与提示，空项目不召回模板说明 | 隐私样本在索引、候选和提示中均不可见，固定空项目查询不命中说明，真实合成事实仍可命中 |
| P1 | 收紧自动记忆准入，补中文召回、架构初始化和安装幂等性检查 | 减少误记、错判项目类型和重复规则，保护既有项目内容 | 否定或无证据输入不成为已确认经验，非插件项目不被套用插件结构，重复初始化稳定且保留用户内容 |
| 持续维护 | 对有争议的通用规则使用同输入对照和保护性测试 | 能判断变更是否解决问题，是否损伤既有不变量 | 目标用例改善，反例与保护项通过，结论能指回测试或源码证据 |

建议先批准 P0 的语义和测试范围，再依据结果决定是否进入 P1。若只改 `media/workspace-scaffold`，只能改善新初始化项目的说明与默认内容，无法修复插件当前 TypeScript 运行时对既有项目的读取行为。因此 P0 需要分别说明模板侧与宿主侧的责任，不能把其中一侧的改动描述成完整隐私修复。

## 2. 骨架的职责与边界

工作区骨架服务于 Codex 参与的复杂、长周期、跨团队 ToB 研发。它为目标项目提供稳定规则入口、业务事实导航、任务组织、验证依据和跨会话记忆结构。骨架复制到不同项目后，业务事实由目标项目维护。它不是插件运行时的 agent 优化器，也不预装某个项目的业务语义。

### 2.1 骨架如何支持一项任务

以下以“修改订单退款审批权限”为例。业务只是说明，不应写入空模板。

| 工作环节 | 现有入口 | 需要确认的内容 |
| --- | --- | --- |
| 首次进入项目 | [AGENTS.md](../media/workspace-scaffold/AGENTS.md)、[ARCHITECTURE.md](../media/workspace-scaffold/ARCHITECTURE.md)、局部规则 | 谁负责审批，改动属于哪一层，有哪些稳定约束。根文件负责导航和稳定规则。 |
| 判断语义与影响面 | [Ontology](../media/workspace-scaffold/.ch/docs/ontology/README.md)、[功能总表](../media/workspace-scaffold/.ch/docs/product-specs/FEATURE_INVENTORY.md)、CodeGraph | 核对角色、关系、状态和 `source_refs`，再回到规格、实现和测试确认。CodeGraph 在建图后辅助定位调用链，不能替代业务规格。 |
| 组织工作 | Tasklist、[计划规则](../media/workspace-scaffold/.ch/docs/exec-plans/README.md)、[计划模板](../media/workspace-scaffold/.ch/docs/exec-plans/TEMPLATE.md) | 大型或高风险 `feature`、`bugfix`、`refactor`、`perf` 记录范围、验收、交接和真实状态。单独的测试、维护或文档任务不新增执行计划。 |
| 验证与交付 | [TESTING](../media/workspace-scaffold/.ch/docs/TESTING.md)、[SECURITY](../media/workspace-scaffold/.ch/docs/SECURITY.md)、[TOOL_POLICY](../media/workspace-scaffold/.ch/docs/TOOL_POLICY.md) | 覆盖允许、拒绝、边界和回归，区分实现、断言、夹具、环境及历史问题。工具策略记录协作约定，执行环境负责授权和强制限制。 |
| 跨会话复用 | [记忆规则](../media/workspace-scaffold/.ch/docs/MEMORY.md)、[热区](../media/workspace-scaffold/.ch/docs/memory/README.md)、[避坑手册](../media/workspace-scaffold/.ch/docs/runbooks/PITFALLS.md) | L1 保存阶段脉络，L2 记录可复用事件，L3 保存稳定事实和偏好，L4 保存规避方法与技能。权限矩阵留在规格，记忆应指回事实来源。 |

### 2.2 三层实现各自承担什么

| 层次 | 当前实现与职责 | 方案需要保护的边界 |
| --- | --- | --- |
| 分发模板 | `media/workspace-scaffold` 有 42 个受 Git 跟踪文件，其中 `.ch/docs` 33 个、`.agents` 6 个、根目录 3 个。随包技能限定为 `codegraph`、`execution-plan`、`ontology`，另含说明、模板、Ontology 查询脚本与测试。 | 保持业务中性、依赖少、可在项目内维护。不要把插件仓库的业务域、历史、配置或生成索引复制到新项目。模板中的 `project.*` 是待目标项目填写的占位。 |
| 插件安装与会话 | [安装器](../src/workspaceScaffold.ts)递归补缺 `.ch`、`.agents`，按需复制架构文档，创建或追加规则，补 `CLAUDE.md` 指针及 `.codegraph/` 忽略项。工作区消息由宿主确认后触发初始化。 | 继续保留式补充。现有规则、技能、项目文档、真实 Ontology、记忆、生成索引和历史计划不能因模板更新而覆盖或删除。架构文档中的 AI 写入仍需用户确认。 |
| 插件记忆与任务执行 | [运行开关](../src/memory/runtimeGate.ts)控制[提示追加](../src/promptRuntime.ts)和[任务后提炼](../src/extension.ts)。插件从热区文件及 `PITFALLS.md` 读取内容，生成物按工作区隔离在 `~/.sinitek_cli/memory-generated/`。 | 插件只管理自己的记忆操作。CLI 历史、仓库文件和宿主验收结论各有职责。验证须使用临时合成项目，不能改变真实任务、会话或 Loop/Loop+ 验收状态。 |

模板清单测试也明确排除了 `profiles`、`memory-indexer`、`memory-recall`、`generated` 和看板等内容。插件仓库可调用更多仓库级技能，不代表骨架使用者自动拥有这些能力。模板 Ontology `--validate` 通过且 `--status-report` 为 `needs-initialization`，说明结构有效，业务事实仍须由目标项目补齐。

据此，模板更新主要影响新初始化项目。运行时修正才能影响仍在使用旧模板的项目。所有同步继续遵循 `.ch/docs/MEMORY.md` 的保留式合并规则。

## 3. Harness² 能力与借鉴范围

[Harness²](https://github.com/google-research/harness2) 是一个研究性的递归 harness 优化框架，支持 Codex 和 OpenCode。它关注在不更新模型权重、缺少可靠任务答案标签的情况下，提出并验证执行 agent 的外部 harness 改动。源码中的核心循环是 Propose–Probe–Compose，并使用结构校验、同任务对照、结果归因和经验复用。

| Harness² 机制 | 实际作用 | 对工作区骨架的适用结论 |
| --- | --- | --- |
| 执行环境契约 | Codex 与 OpenCode 各用 `SurfaceSpec` 描述常驻说明、技能、子代理、脚本、hook 或 plugin 的合法路径和格式。 | 可以借鉴静态契约测试，检查规则入口、文件路径、引用完整性和随包技能清单。不能把不同 CLI 的目录约定视为通用格式。 |
| 受控提案 | 提出通用执行改进和领域知识候选，再按串行或并行模式细化、组合。 | 评审时分开通用 harness 规则与目标项目业务事实。当前不需要把在线自动提案机制放进插件。 |
| 同任务对照 | 基线与改动版本使用相同任务输入，记录轨迹、产物、候选文件和选择理由。 | 复发问题先建立固定反例和合成场景，再比较改动前后行为。一次成功不等于规则正确。 |
| 结构校验 | 候选检查路径白名单、frontmatter、技能触发、脚本语法、引用和常驻文本等要求。 | 将隐私边界、兼容不变量和模板清单纳入现有测试。不要以自然语言自评替代确定性验收。 |
| 证据归因 | 逐项对照改动与执行轨迹。多个改动混杂或缺少可迁移证据时，可标记为 `confounded` 或 `NO_ENTRY`。 | 记忆、Ontology 和产品事实必须有来源、适用条件与核验结果。归因不清的材料不升级为长期规则。 |
| 经验复用 | 按 benchmark、domain 和 recursion mode 隔离经验库，并保存采纳状态、理由和证据。 | 可借鉴“证据先于重复”的准入思想。研究框架的候选 harness 库不等于本项目的 `.ch/docs/memory/`。 |

Harness² 将 system prompt、guardrails、memory、tool guidance、subagents、skills、scripts 和 plugins 作为可编辑组件，并区分始终加载内容与按需加载内容。某些限制依赖模型遵循，某些 OpenCode plugin 或 Codex hook 能参与工具环节。项目的 `.ch/docs/TOOL_POLICY.md` 是策略文档，不是 hook 或宿主权限检查器。

论文在 WorkBuddy-Bench、JobBench 和 LAB 上报告了部分任务的正向结果，也记录了候选选择、共同错误假设和执行波动造成的退步。研究结果只适用于论文列出的模型、执行器和任务基准，不能推断本插件用户的项目会获得相同效果。

### 3.1 本地核对

上游源码检出默认分支 `main` 的 `6868817518876de8fd170c6a8354daca273b6191`，源码包许可证为 Apache 2.0。论文页面声明 CC BY 4.0。捆绑基准和第三方 runner 需分别按其许可证核查。源码留在 `~/work/harness2`，本任务没有导入插件。

官方 demo 用 `k=2` 分别运行并行、串行和双模式，首次执行均完成示例任务。使用相同设置再次运行时跳过已完成任务。`test_workflow`、`test_stage_retry`、`test_requested_mode_resume` 和 `test_task_input_identity` 共 23 项通过。这些结果只说明上游合成流程和恢复契约可运行。

把模板目录作为输入交给上游 `tree.read_tree` 后，Codex surface 识别根 `AGENTS.md` 和三个 `SKILL.md`，未覆盖 `.ch/docs` 中的 33 个文件。OpenCode 默认 surface 读到 0 个文件，因为它使用 `systemprompt.md`、`guardrails.md` 和独立 `skills/` 目录。结果体现当前模板遵循 Codex 目录语义，不表示两个 CLI 可以直接共用一套骨架。

## 4. 已复现的问题

以下行为在临时合成工作区复现。没有读取或改写用户的 `~/.sinitek_cli/` 任务、会话、群聊、日志或提示词数据，也没有把测试记忆送给模型服务。

### 4.1 P0 隐私元数据未进入运行时索引判定

[memoryFiles](../src/memory/memoryFiles.ts) 会剥离 XML 风格 `<private>`、`<no-memory>` 和 `<memory-private>` 区块。但 [memoryIndexer](../src/memory/memoryIndexer.ts) 读取热区后直接把章节正文切成 observation，没有读取 frontmatter 中的 `private: true`、`memory_visibility: private` 或 `memory_visibility: no-memory`。只含虚构标记的合成 `LESSONS_LEARNED.md` 证明这些文档级标记仍会进入索引并出现在匹配提示中。`archived` 和 `superseded` 样本也仍可召回。

这说明关闭开关、写入文档级隐私声明或过滤导出结果，均不能代替插件索引入口的隐私判定。独立 Python `memory-indexer` skill 已能跳过整份私有文档并剥离私有区块，但它没有接入扩展 TypeScript 运行时。应先统一契约和测试覆盖，而不是复制一套新 memory 库。

### 4.2 P0 空模板会召回填写说明

模板复制到临时项目后，经实际索引和 prompt builder 检查，七份热区文件与 `PITFALLS.md` 共形成 39 条 observation，主要来自更新说明、建议结构和 starter 留空说明。固定 11 个合成查询中，7 个在启用开关时附加内容，合计 2743 个字符。关闭开关时均未附加。把说明移出索引正文后，这组查询不再命中。另有真实合成经验的索引仍能按精确词命中。

这不是线上命中率，而是空模板说明和可复用事实共用索引通道的直接证据。应先将填写说明放到不参与 observation 构造的位置，保留空白热区结构，再用固定脱敏查询确认空项目不召回说明且有效事实仍可召回。

### 4.3 P1 自动记忆会受否定句和弱证据误导

[memoryConsolidator](../src/memory/memoryConsolidator.ts) 用简单文本匹配判断是否写入。合成输入 `没有踩坑。` 仍写入 `PITFALLS.md`。`本次不涉及迁移或回滚。` 和 `暂时没有确定根因，待验证。` 仍进入事件提取。

这证明自动事件或坑点可能成为长期记忆候选，不代表每条都会进入模型上下文或已经影响用户工作。候选应包含明确场景、措施、观察证据和来源。缺少正向事实或尚待验证时，不应升级为已确认经验。业务规则仍以目标项目权威来源为准。

### 4.4 P1 中文长句召回缺少可靠覆盖

TypeScript indexer 会把连续中文作为一个整体词项，没有使用 Python 召回脚本已有的中文二元词元扩展。合成样本新增“导入订单前保留小数”后，查询“导入订单”或 `Decimal` 可以命中，长句“请检查导入订单前保留小数的规则”未命中。单一样本不足以判断整体召回质量，因此先加固定结果测试，再比较有边界的分词或 n-gram 策略，避免为提高召回而放大无关内容。

### 4.5 P1 架构初始化提示假设当前仓库是 VS Code 插件

`buildArchitectureInitializationModelPrompt` 将任意根目录描述为“VS Code 插件项目”，并对 Node/TypeScript 默认要求 `npm run build`。仅有 `go.mod` 或 `pyproject.toml` 的临时工作区生成了同样提示。由于用户确认后会写入 `ARCHITECTURE.md`，这会把与项目事实不符的假设带入正式文档。

应从可核实的项目文件和目录推断技术栈。无法确定时应明确记录未知，再按实际仓库事实寻找验证入口，不预设本插件的技术栈和命令。

### 4.6 P1 安装状态判断与首次重复执行存在边界问题

[isWorkspaceHarnessInstalled](../src/workspaceScaffold.ts) 将任意 `.ch` 目录视为已安装，空 `.ch` 也会命中。空工作区首次安装会写入完整模板 `AGENTS.md`，立即再次调用时因文件没有 append marker，会再追加一份模板。已有自定义 `AGENTS.md` 的路径和第三次已存在 marker 的路径没有相同追加问题。当前测试缺少“新装后立即重复调用”的案例。

这是安装状态和幂等性测试缺口，不能据此批量覆盖已有目录。若 `.ch` 目录不足以证明安装完整，需单独设计向前兼容的识别方式。现有合法但无标记的项目必须保持为既有或未知状态，不能触发覆盖或全量重装。

## 5. 分阶段实施建议

### 阶段一 · P0 统一隐私契约并消除空模板噪音

1. 明确两类入口共享的 frontmatter 语义，至少覆盖 `private` 与 `memory_visibility`。整份 `private` 或 `no-memory` 文档应在索引内容和提示候选构造前跳过，内联私有区块继续剥离。
2. 为 `archived`、`superseded` 等状态定义允许值与处理方式。隐私元数据无效或解析不明时不得静默按公开内容处理。
3. 将使用说明、留存门槛、隐私说明和结构示例放到不参与 observation 构造的 `.ch/docs/memory/README.md` 或 runbook。热区文件只保留元数据、标题、空内容区和项目真实条目。
4. 用临时仓库和合成私有标记测试 Python skill 与 TypeScript 运行时两条读取路径。检查私有正文不进入 observation、候选提示、summary、debug 或调用日志，公有正文仍能正常召回。
5. 用固定空项目查询验证说明不再注入。另用合成真实经验验证有效内容仍可命中。不要读取真实 home 数据作为测试夹具。

### 阶段二 · P1 收紧记忆准入并补召回覆盖

1. 关键词只用于发现候选，不能独立证明发生过问题。补充否定句、空响应、仅错误码、待验证根因、词中碰撞和真实已确认经验的对照测试。
2. 只有包含明确场景、可复用措施、观察证据和安全来源的材料才进入已确认记忆。无法确认时不写入长期条目。每轮仅将确有价值的事件写入 `EVENT_MEMORY.md`，不把普通成功和泛化措辞写成坑点。
3. 建立中文召回固定集，覆盖两字短语、复合长句、英文标识混写、分隔符、近似但不同主题及无关内容。比较目标项命中、明显误召回和附加 prompt 字符数，再选择局部可解释的策略。
4. 保持无命中为正常状态，不能为了填满上下文而把所有段落送入提示。权限、状态和业务验收继续指向规格与 `source_refs`。

### 阶段三 · P1 修正架构初始化与安装器性质

1. 让架构初始化提示根据可观察到的项目文件和目录描述当前项目，覆盖 TypeScript/VS Code、Python、Go、多语言项目和信息不足的项目。验证命令从项目自己的文档或清单查找，未知时明确写为未知。
2. 将安装器保持为保留式补充操作，不转成覆盖同步器。补充首次安装后立即重复调用、自定义根规则、人工删除 marker、既有 `.ch` 的旧项目及局部缺项 fixture。
3. 覆盖用户已编辑的架构说明、现有 skills、Ontology、memory、生成索引、active/completed 计划、CRLF 和 `.gitignore`。按路径确认哪些内容可补、哪些必须原样保留。
4. 如需新增安装标记，先说明迁移兼容方式。删除或覆盖只能是用户明确选择的独立迁移，默认更新须给出 before/after 与冲突报告。

### 阶段四 · 将证据对照纳入日常规则维护

规则提案记录基线、触发场景、同输入下的行为差异、反例、未解决失败和保留理由。通用 harness 约定与项目专有业务语义分开。先运行确定性契约测试和合成项目 fixture。只有现有测试无法回答具体行为问题时，才扩展相应测试场景，并由维护者复核结果。

候选改动通过 `npm run build`、相关单测、工作区 scaffold Ontology 校验和保留式合并 fixture 后再进入评审。对照结果被多个改动混杂时，不归因给其中一项。维护文档和 memory 模板时无需添加运行时优化器或新核心技能。

若 P0 仅涉及说明文档和 fixture，使用任务列表及验证记录即可，不新增 `.ch/docs/exec-plans` 计划。若要同时修改 TypeScript runtime、设置界面或安装状态等跨模块行为，先依据 `.ch/docs/exec-plans/README.md` 创建独立 `feature` 或 `bugfix` 计划，并明确语义、兼容边界、测试和产品清单影响。

## 6. 验收矩阵与明确不做

| 范围 | 必测用例 | 通过条件 |
| --- | --- | --- |
| 隐私索引 | `private: true`、两种 `memory_visibility` 私有值、有私有区块的公开文档、缺失字段、无效字段 | 私有正文不进入索引、候选和提示。公开正文可正常召回。无效隐私声明不会被静默放行为公开。 |
| 状态与模板 | active、`superseded`、`archived`、空白 starter、说明文档、一条真实合成经验 | 只有允许的活动事实按门槛召回。空项目不注入说明或 `TODO`。真实经验来源和内容保留。 |
| 自动记忆 | 正向与否定陈述、词中碰撞、空输入、错误码、待验证根因、含措施和证据的经验 | 否定及弱证据输入不生成已确认坑点或事件。证据完整条目可保留并回指来源。 |
| 中文召回 | 短语、长句、混写、不同主题近词和无关内容 | 固定查询能找到目标经验，不明显扩大无关召回。无命中时保持不注入。 |
| 架构初始化 | TypeScript/VS Code、Python、Go、多语言与缺少 manifest | 提示按项目事实生成结构和验证入口。不把非 Node 项目默认写成插件或要求 `npm run build`。未知内容明确标注。 |
| 安装保留 | 首次安装后立即重复、自定义根 AGENTS、存在 `.ch` 的旧项目、局部缺项及已有用户资产 | 模板规则不重复，已有用户文件不被静默覆盖，缺失项可补齐，安装状态不确定时不误报完整。 |
| 变更评审 | 同输入基线、目标场景、反例、保护项、失败与恢复路径 | 改动目标和保护项均有确定性证据。无法归因的结果不作为采纳依据。 |

当前不建议复制 Harness² 源码或 Python 执行栈到扩展，不预装 Codex/OpenCode 双套组件树，不增加后台自动重写或跨项目批量迁移，也不把现有三个随包技能替换为一组研究用技能。上游源码只作为本地研究参考，不成为本方案的运行依赖。

所有试验保持在合成或经授权的工作区内，不自动改写真实项目的规则、产品规格、Ontology、偏好、长期记忆或 Loop/Loop+ 验收状态。发生行为、权限、流程或验收变化时，再按项目规则更新功能清单及事实来源。

## 7. 后续简化评估（本轮只记录，不实施）

用户补充要求关注骨架是否存在过渡设计，并指出低收益、占用存储或干扰 AI 执行的部分。以下是待验证的候选，不是本轮移除决定。本轮仍只实施已经明确的 P0/P1 修复，任何目录、记忆类型、技能或安装行为的删除与迁移都不在当前范围。

先区分两类负担。受 Git 跟踪的 `media/workspace-scaffold` 有 42 个文件，合计内容约 167 KB。对单个项目而言，这不是显著的磁盘占用，文件数也不能独自证明设计过度。需要优先观察的是入口重复、空白模板被 AI 读取、长期未使用的结构是否阻碍新增项目，以及派生数据是否重复保存。

| 候选方向 | 当前迹象 | 可能收益 | 主要风险 | 建议先验证 |
| --- | --- | --- | --- | --- |
| 固定七份记忆热区 | 模板包含 `ROLLING_SUMMARY.md`、`EVENT_MEMORY.md`、`PROJECT_CONTEXT.md`、`USER_PREFERENCES.md`、`PENDING_ITEMS.md`、`ACTIVE_RISKS.md`、`LESSONS_LEARNED.md`；复杂任务入口还会引导阅读热区 | 合并低频且语义相近的空文件，减少空文件、首次读取数量和维护入口 | 风险、待办、偏好、长期事实的准入和清理周期不同。合并后可能让过期内容不易识别，或要求运行时迁移 | 在合成项目统计每类文件的空置比例、条目数、召回频率与过期清理结果；比较精简原型，确认隐私、来源和清理责任仍清楚。低频不等于无价值 |
| 空白热区和 runbook 的填写说明 | 多份 starter 带有用途说明、分节建议和结构模板。当前 P0 正在处理会进入 observation 的说明噪音 | 把必要的维护约定集中在索引或一个说明入口，让数据文件专注承载真实条目 | 过度压缩会使首次使用者无法判断事实写入位置；存储减少可能很小，人工操作也可能变难 | 先完成 P0 并重测空项目查询，再检查目标项目是否能准确找到记录位置。只移除重复说明，不移除每种条目唯一的准入、隐私和清理约定 |
| Ontology 的双 domain、schema 与校验技能 | 模板包含 `project-system`、`harness-governance`、schema、manifest 和查询校验脚本，服务于来源导航及结构校验 | 可为小型项目提供更薄的初始化状态，降低空本体的目录和概念负担 | 失去 `source_refs`、关系校验、跨域工作流与项目初始化步骤，会让代理在业务事实不完整时更难发现缺口 | 用单业务 domain 合成项目对比，确认概念、关系、来源和工作流校验仍完整；记录实际减小的文件量与消失的保护能力，再决定是否把某些模板域延迟创建 |
| 预置的历史归档和空专题文件 | `PITFALLS_HISTORY.md` 已有归档入口，同时分发四份空主题 runbook。专题内容尚未出现时会增加路径和导航项 | 真实问题出现后再创建主题文件，减少空目录或空文件 | 链接、迁移和索引规则可能悬空；归档规则若被拿掉，失效条目可能重新混入当前避坑面 | 分别评估延迟创建空专题和延迟创建历史入口。先检验主 `PITFALLS.md` 与 `runbooks/README.md` 能否独立工作，并核对创建专题后索引、相对链接和迁移语义 |
| 架构模板中的通用结构示例 | `ARCHITECTURE.md` 含目录布局、分层职责、推荐依赖方向及扩展清单，部分项目可能没有这些层次 | 缩短新项目默认接收的架构说明，减少代理把通用建议当成当前项目事实的机会 | 过度删除会丢失分层与事实校验提醒，非典型项目可能缺少可用的架构讨论框架 | 对照 Python、Go、单体和多语言合成项目，统计哪些段落被项目改写或删除；只保留问题式导航与真实边界约束，例子须明确为可选建议 |
| 记忆运行时生成文件 | Markdown 热区是事实来源，插件运行时另外生成索引、召回清单、观察记录、清单文件和单次召回产物；记忆输出位于本地运行数据目录，不在分发模板中 | 若文件没有读者或相互完全可推导，可缩减重复快照、磁盘保留量和重建动作 | 某些文件可能被诊断、脚本或旧版读取路径依赖；删除可能影响旧版本兼容、隐私过滤或故障定位 | 按生成文件逐一确认生产者、消费者、保留期、再生方式和版本兼容；先证明可缩减后再修改写入格式，不按文件数量推定可删 |
| 三个随包技能及其触发说明 | scaffold 仅随包提供 `codegraph`、`execution-plan`、`ontology`，现行规则要求技能高复用、低噪音 | 清理重复的调用说明和导航文字，降低常驻规则的阅读负担 | 三项覆盖的职责不同。删除 Ontology 或执行计划入口会弱化业务事实和复杂任务的追溯，删除 CodeGraph 导航会增加调用链探索成本 | 用固定任务记录实际触发、漏触发和重复读取情况。只有职责已被别的稳定事实来源完整接管且保护测试通过时才考虑合并 |
| 根规则与各专题索引的重复导航 | `AGENTS.md` 负责任务路由和稳定约束，`.ch/docs/README.md` 负责文档定位，专题文档说明细节；相同路径可能出现在多个入口 | 合并只负责定位的重复句，降低每项任务接收的重复提示 | 多处文字外观相近但作用不同，若把约束或事实来源检查一并删掉，会改变任务路由和验证边界 | 先将候选段落分类为约束、操作步骤、导航或来源定义；用现有契约测试保护行为，仅合并不增加信息的导航，不删除唯一约束 |

### 简化决策门槛

1. 为候选明确目标使用者、实际消费者、存储变化、默认读取变化和移除后的责任归属。缺少消费者或重复源证据时保持现状。
2. 分别记录新装项目和长期项目的基线，包括空文件比例、首次打开文件数、触发和漏触发、召回字符量、生成物体积、维护成本及初始化后被保留的内容。不要用空 starter 代表既有项目价值。
3. 在合成 fixture 中并列比较现行方案和精简原型，覆盖用户规则、Ontology 来源、活动与完成计划、生成索引、隐私标记、空内容和 CRLF。若需改变目录或存储格式，先明确旧项目读取、迁移和回滚路径。
4. 优先考虑删除重复导航、合并重复说明或延迟创建空专题。不得自动合并业务事实、删除用户文件、改变任务验收状态，也不得为了减少文件数取消唯一的验证职责。
5. 只有可测量的负担下降、项目事实和隐私保护不退化、后续维护责任仍明确时，才把候选纳入新的实施范围。若收益主要是目录更短，则保留现状。

本节不创建实施任务，也不预先决定上述候选是否应移除。每项后续实施都要先取得对应基线和兼容证据，再独立纳入范围。

## 8. 已完成核验与来源

本次调研完成以下有限验证。这些结果说明测试覆盖范围内的行为，不代表方案中提议的 runtime 改动已经实现。

- Harness² deterministic demo 的 parallel、sequential 和 both 模式首次执行均成功。同设置再次运行时恢复并跳过已完成任务。四个上游 workflow 与恢复测试共 23 项通过。
- scaffold 根目录 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。`--status-report` 返回 `needs-initialization`，符合项目中性占位。Ontology Python 单测 9 项通过。
- 插件独立临时 outDir 编译通过。使用临时 `HOME` 运行 `workspaceScaffoldSkillPaths.test.js`、`workspaceHarnessInitialization.test.js` 和 `memory/*.test.js` 共 25 项通过。
- 合成工作区核对了隐私标记、记忆状态、空模板、普通英文、中文短句、架构初始化提示和安装重复调用。未触碰真实用户记忆、任务数据或真实模型会话。
- 调研时未运行 `npm run build`，因为没有修改运行时代码。本文为 Markdown 方案稿，直接验证范围是链接、术语和 diff。

### 参考来源

- [Harness² 开源仓库 README](https://github.com/google-research/harness2)，上游能力、支持范围、安装和组件说明。
- [Harness² main commit `6868817`](https://github.com/google-research/harness2/commit/6868817518876de8fd170c6a8354daca273b6191)，本次核对的源码快照。
- [Harness² 论文 `arXiv:2610.14224v1`](https://arxiv.org/abs/2610.14224)，研究方法、实验结果和局限。
- `~/work/harness2/harness2/core/`，本地只读核对的递归、选择、经验库、上下文、任务调度和结果恢复实现。
- [`media/workspace-scaffold`](../media/workspace-scaffold)，目标通用模板和契约测试。
- [`workspaceScaffold.ts`](../src/workspaceScaffold.ts)、[`memoryPaths.ts`](../src/memory/memoryPaths.ts)、[`memoryFiles.ts`](../src/memory/memoryFiles.ts)、[`memoryIndexer.ts`](../src/memory/memoryIndexer.ts)、[`memoryRecall.ts`](../src/memory/memoryRecall.ts)、[`memoryConsolidator.ts`](../src/memory/memoryConsolidator.ts)、[`promptRuntime.ts`](../src/promptRuntime.ts) 和 [`modelSettings.ts`](../src/extensionHost/modelSettings.ts)，本仓库相关运行时路径。
- [`workspaceScaffoldSkillPaths.test.ts`](../src/test/shared/workspaceScaffoldSkillPaths.test.ts)、`.ch/docs/ontology/domains/harness-governance.json`、[功能清单](../.ch/docs/product-specs/FEATURE_INVENTORY.md)、[记忆流转规则](../.ch/docs/MEMORY.md) 和 [CodeGraph 对齐](../.ch/docs/references/codegraph.md)，模板契约与项目事实来源。

[upstream]: https://github.com/google-research/harness2
