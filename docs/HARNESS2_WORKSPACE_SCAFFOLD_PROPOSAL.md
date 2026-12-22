# Harness² 与携宁 CLI 工作区骨架对比及升级建议

2026-12-22 · 评审稿 · 对照携宁 CLI `bf94afbe` 和 [Google Research Harness² `6868817`][upstream]。本文只提出方案，未改变现行产品行为、模板或安装流程。

## 1. 建议拍板的范围

**保留现有目录和三个核心技能。先修记忆和初始化的准确性，再把 Harness² 的对照验证方法用在骨架维护上。** 日常任务维持现有成本。只有当一条经验准备成为长期规则，或一项通用改动准备发给所有新项目时，才为它补一组能验证效果的对照。

| 顺序 | 建议 | 对用户的收益 | 如何判断值得继续 |
| --- | --- | --- | --- |
| P0 | 先处理整份文档的隐私标记，分开模板说明和项目记忆 | 私有内容不参与插件召回，新项目不会凭空出现用户偏好或踩坑记录 | 合成私有样本进入索引和提示的次数均为 0，空项目 11 条查询无模板注入，真实条目仍可命中 |
| P1 | 改造自动记忆的采纳条件，校正架构初始化，补安装完整性与重复执行测试 | 减少误记、错认技术栈和重复规则，保住已有项目资产 | 否定句不写入，已验证经验可追溯，非插件项目不被指定为插件，多次初始化内容稳定 |
| P2 | 在插件仓库内对规则变更做小规模对照，先用已有测试和合成项目 | 能回答哪条改动改变了行为、代价多少、何时应保留旧版 | 同一输入下目标问题改善，保护项全部通过，换一个未参与设计的场景仍有效 |
| 有条件再做 | 付费模型多次试跑、跨任务自动提案、历史项目批量升级 | 只为确有复发证据且常规测试难以判断的问题付费 | 明确预算、隔离和回退方式后单独评审，不作为启用骨架的前置条件 |

建议首批只批准 P0。**如果只能改一处，先改插件读取记忆的入口。** 单改新模板无法保护存量项目。若范围仅限 `media/workspace-scaffold`，先做说明与正文分离、经验填写示例和入口精简，同时保留宿主侧未解决项，不能宣称整份文档的隐私保护已生效。

## 2. 先界定我们要保留的能力

[骨架的使命](../media/workspace-scaffold/AGENTS.md)面向 Codex 参与的复杂、长周期、跨团队 ToB 研发。它让下一位接手者能找到规则、业务事实、改动理由、验证证据和未完成项。复制到不同项目后，业务事实由目标项目维护。骨架要能独立阅读，插件、各 CLI 的专有能力和可选工具各自有边界。

### 2.1 一项任务怎样使用骨架

以“修改订单退款审批权限”为例。下表说明职责划分，示例业务不应预装到模板中。

| 时点 | 现有入口 | 这一步应当回答的问题 |
| --- | --- | --- |
| 首次进入 | [AGENTS.md](../media/workspace-scaffold/AGENTS.md)、[ARCHITECTURE.md](../media/workspace-scaffold/ARCHITECTURE.md)、局部规则 | 谁负责审批、代码该改哪层、哪些约束不能越过？根文件保留导航和稳定规则。 |
| 判断语义和影响面 | [Ontology](../media/workspace-scaffold/.ch/docs/ontology/README.md)、[功能总表](../media/workspace-scaffold/.ch/docs/product-specs/FEATURE_INVENTORY.md)、CodeGraph | 先查角色、关系、状态和 `source_refs`，回到实际规格、实现和测试核实。已建图时再追调用者。业务承诺仍由规格负责。 |
| 组织工作 | Tasklist、[计划规则](../media/workspace-scaffold/.ch/docs/exec-plans/README.md)、[计划模板](../media/workspace-scaffold/.ch/docs/exec-plans/TEMPLATE.md) | 大型或高风险的 `feature / bugfix / refactor / perf` 记录范围、验收、交接与真实状态。测试、维护、文档单独执行时不增设计划。 |
| 验证与交付 | [TESTING](../media/workspace-scaffold/.ch/docs/TESTING.md)、[SECURITY](../media/workspace-scaffold/.ch/docs/SECURITY.md)、[TOOL_POLICY](../media/workspace-scaffold/.ch/docs/TOOL_POLICY.md) | 覆盖允许、拒绝、边界和回归，区分实现、断言、夹具、环境及历史问题。工具策略是文字约定，授权和强制限制由执行环境负责。 |
| 跨会话复用 | [记忆规则](../media/workspace-scaffold/.ch/docs/MEMORY.md)、[热区](../media/workspace-scaffold/.ch/docs/memory/README.md)、[避坑手册](../media/workspace-scaffold/.ch/docs/runbooks/PITFALLS.md) | L1 压缩阶段脉络，L2 记录可复用事件，L3 保存稳定事实和偏好，L4 保存规避方法与技能。权限矩阵留在规格，记忆指回出处。 |

[模板清单测试](../src/test/shared/workspaceScaffoldSkillPaths.test.ts)明确限制随附技能为 `codegraph`、`execution-plan`、`ontology`，还检查不携带 `profiles`、`memory-indexer`、`memory-recall`、`generated`、看板等。开发本插件时能调用更多仓库级技能，接入骨架的用户并不自动拥有它们。模板的 `project.*` 是占位。此次模板 `--validate` 通过且 `--status-report` 返回 `needs-initialization`，两者分别说明结构有效、业务事实仍待目标项目补齐。

### 2.2 三层边界决定改动放在哪里

| 层次 | 当前实际行为 | 升级要保护什么 |
| --- | --- | --- |
| 分发模板 | 42 个受 Git 跟踪的文件。其中 `.ch/docs` 33 个，`.agents` 6 个，根目录 3 个。包含说明、模板、ontology 查询脚本和测试。 | 业务中性、低依赖、能在项目内长期维护。避免把插件仓库自己的业务域、历史、配置和生成索引复制出去。 |
| 插件安装与会话 | [工作区消息](../src/panelMessageHandlers/workspace.ts#L188-L202)调用[宿主确认与初始化](../src/extensionHost/modelSettings.ts#L705-L829)。[安装器](../src/workspaceScaffold.ts#L125-L136)递归补缺 `.ch`、`.agents`，按需复制架构文档，创建或追加规则，缺失时创建 `CLAUDE.md` 指针，补 `.codegraph/` 忽略项。根级 `.vscodeignore` 不在这条复制路径中。 | 保留自定义规则、技能、项目文档、真实本体、记忆、生成索引和历史计划。CodeGraph 单独启用。AI 编写架构文档需二次确认。安装器没有通用的版本合并器。 |
| 插件记忆与任务执行 | [运行开关](../src/memory/runtimeGate.ts)控制[提示追加](../src/promptRuntime.ts#L364-L395)和[任务后提炼](../src/extension.ts#L6434-L6479)。插件读取 7 份热区文件及 `PITFALLS.md`，生成物按[工作区路径](../src/memory/memoryPaths.ts)隔离在 `~/.sinitek_cli/memory-generated/`。Loop+ 已有[独立验收与材料版本检查](LOOP_PLUS_PARALLEL_CLONE_REVIEW.md)。 | 插件开关只管理插件自己的记忆操作。CLI 自带历史、仓库文件、宿主验收结论各有独立职责。离线试验不得写回真实任务或改变验收状态。 |

由此可见，升级模板首先影响新装项目。旧项目的同名文件默认保留，运行时修正才能覆盖仍在使用旧模板的用户。同步时仍遵循 `.ch/docs/MEMORY.md` 中的保留式合并规则。

## 3. Harness² 能力和研究边界

官方源码仓库 [google-research/harness2][upstream] 当前检出的是公开默认分支 `main` 的 `6868817518876de8fd170c6a8354daca273b6191`，时间为 2026-11-01。源码包许可证是 Apache 2.0，论文在 arXiv 页面声明 CC BY 4.0，捆绑的基准和第三方 runner 各自遵循原许可。工作树位于 `~/work/harness2`，约 8.1 MB。此任务没有把上游代码导入插件。

### 3.1 它实际做什么

Harness² 研究如何在不更新模型权重、没有可靠任务答案标签时，改善一个执行 agent 的外部 harness。论文重点是“先观测、再提出、运行验证、最后决定是否保留”。源码的实现远比一组 README 建议具体。

| 能力 | Harness² 的实现 | 可供本仓库借鉴的部分 |
| --- | --- | --- |
| 多种执行环境 | Codex 和 OpenCode 各有一套 `SurfaceSpec`，定义始终加载的说明、技能、子代理、脚本、hook 或 plugin 的合法路径与格式。 | 让规则契约由适量的静态测试守护。按 Codex 目录识别规则，不能假定不同 CLI 的目录彼此通用。 |
| 受控提案 | 每轮提出两个视角，一个寻找跨场景的执行改进，一个寻找当前领域知识，再按串行或并行模式细化、组合。 | 对本任务先分开通用 harness 规则和目标项目业务语义。暂不引入在线自动改写。 |
| 真实对照 | 基线和改动版本在同一任务输入上分别运行，保存轨迹、产出、候选文件和选择理由，再比较观察到的变化。 | 在模板或复发规则争议上先写确定性反例和合成场景。外部模型对照留到单测无法回答时。 |
| 结构校验 | 候选必须通过路径白名单、必需 frontmatter、技能触发、脚本语法、引用完整性、常驻文本长度等检查。无效项重试并反馈原因，失败时回退到起始 harness。 | 把明确的兼容不变量和隐私不泄漏纳入现有测试，不把 “AI 说结果更好” 当验收。 |
| 证据归因 | 反思提示要求逐项对照改过的组件与实际轨迹。变化被多个改动混杂时标记为 `confounded`，没有具体可迁移对照就写 `NO_ENTRY`。 | 只有有来源、条件、结果且经核实的经验才能进入热区、ontology 或产品事实。一次被采用本身不是正确性证明。 |
| 经验再用 | 以 benchmark、domain 和 recursion mode 分隔经验库，保存完整采纳 harness、选择理由、观察证据及提示线索。后续任务只能看到符合隔离规则的先前条目。 | 参考这套“证据先于重复”的方法。**不把它的候选 harness 库当成本插件的 `.ch/docs/memory/`，更不把完整上下文复制到真实任务中。** |
| 预算和恢复 | ledger 断言每种模式的核心实验调用数量满足 `R=4k` 和 `P=3k`。文件指纹和输入指纹用于判断运行是否能复用，拒绝错误候选后最多受控重试。 | 对插件工作流的离线评测显式计数执行轮次、token、延迟、回退和失败，不以单个成功例子代替预算。 |

README 列出八种可编辑组件，即 system prompt、guardrails、memory、tool guidance、subagents、skills、scripts 和 plugins。论文区分必定加载的内容和按需加载的脚本、skill、subagent 等。有些控制器只能提示模型遵守，某些 OpenCode plugin 或 Codex hook 可以参与工具环，能力边界由具体平台决定。我们的 `.ch/docs/TOOL_POLICY.md` 是静态策略说明，不是这些 hook，也不是宿主权限检查器。

作者在 WorkBuddy-Bench、JobBench 和 LAB 上报告了一步改进最高约 11.5 分、4.5 分和 11.8 个百分点。结果仅适用于论文列出的模型、执行器、任务基准和预算。论文也列出因候选选择、共同错误假设及执行波动而退步的例子。作者明确指出追加执行会增加推理成本、共享模型判断有偏差、采用的修改不能保证迁移，并将经验库治理和自适应分配预算列为未来工作。上述数字不证明本插件用户的仓库会有相同收益。

### 3.2 本地核对与来源可信度

从默认分支直接读取源码，调用官方本地 demo 运行 `k=2` 的并行模式、串行模式、两种模式和首次结果缓存恢复。三种首次运行均完成示例任务且无失败，第二次相同设置恢复时跳过已完成任务。对 `test_workflow`、`test_stage_retry`、`test_requested_mode_resume`、`test_task_input_identity` 运行 23 项测试并全部通过。这些命令只验证研究仓库的合成流程与其记录契约。

再将 `media/workspace-scaffold` 的**模板目录作为输入**交给上游 `tree.read_tree`，不把模板内容改写或保存到上游仓库。Codex surface 识别到根 `AGENTS.md` 和三个 `SKILL.md`，但不包含 `.ch/docs` 的 33 个文件。OpenCode 的默认 surface 读到 0 个文件，原因是它使用 `systemprompt.md`、`guardrails.md` 和独立 `skills/` 目录。这是目录契约的直接结果，不是对两个 Codex CLI 名称的推断。

Harness² 的默认 setup 文档要求 Linux、Python 3.12、`uv`，模型运行另需 CLI、认证和各 benchmark 条件。它还明确指出公开 benchmark 可能泄露评分数据，建议在 benchmark 任务运行时从网络层阻断对应站点。实验 CLI 可以启动真实模型会话，增大 `k` 会产生额外执行和编辑成本。故此方案不在 VS Code 扩展中启动它，不以插件真实会话做研究输入，也不将其 Python 依赖或第三方基准并入现有 TypeScript 扩展。

## 4. 证据和发现

下列行为在带合成内容的临时工作区复现。没有读取或改写用户的 `~/.sinitek_cli/` 任务、会话、群聊、日志或提示词数据，也没有把测试记忆送给模型服务。

### 4.1 高优先级隐私边界

运行时 [memoryFiles](../src/memory/memoryFiles.ts) 会剥离 XML 风格 `<private>`、`<no-memory>` 和 `<memory-private>` 区块，但 [memoryIndexer](../src/memory/memoryIndexer.ts) 读取热区后直接把章节正文切成 observation。它没有读取 frontmatter 的 `private: true`、`memory_visibility: private` 或 `memory_visibility: no-memory`。用只含虚构标记的合成 `LESSONS_LEARNED.md` 验证时，上述文档级标记的正文仍出现在内存 index 和匹配的注入提示中。状态为 `archived`、`superseded` 的样本也仍会召回。关闭插件记忆的对照没有追加提示。不能把关闭开关、文档级声明或导出工具的过滤假定为索引过滤。

本仓库独立的 Python `memory-indexer` skill 已能跳过整份私有文档并剥离私有区块，但它没有接入 VS Code 扩展的 TypeScript 运行时读取链。需要修的是两个入口的一致性和 tests，不是从 Harness² 搬一个 memory 库。

### 4.2 空项目会注入说明文字

复制模板到临时工作区并调用实际索引和 prompt builder 时，七份热区文件与 `PITFALLS.md` 的索引共计 39 条 observation。它们主要来自“什么时候更新”“建议结构”“starter 默认留空”等说明。固定 11 个构建、迁移、回滚、踩坑、风险、订单示例等合成查询里，7 个在开启开关时附加了内容，总计 2743 个字符。关闭开关都不附加。将说明从索引正文移出后，对照查询均不再命中。另起一组含真实合成经验的索引后，精确词仍命中。因此不必牺牲热区格式，而应确保注入只读取可复用项目事实。

这不是用户真实查询的命中率，也不是可以外推到线上样本的百分比。它证明了空模板并非空召回，以及说明文字和事实数据当前共用通道。应先用脱敏 golden set 给出当前基线，再决定召回质量提升是否值得扩大。

### 4.3 自动记忆有单关键词误判路径

[memoryConsolidator](../src/memory/memoryConsolidator.ts) 以简单文本匹配决定是否写入。`没有踩坑。` 仍写入 `PITFALLS.md`，`本次不涉及迁移或回滚。` 和 `暂时没有确定根因，待验证。` 仍进入事件提取。复现显示实际行为，**不表示每条内容都会进入模型上下文或已经影响用户工作**。风险在于自动事件标题和正文能成为长期记忆候选，并且缺乏足够明确的正向事实判据。

扩展后的经验条目应保留场景 cue、措施、观察证据和可信度，并允许无条目结果。先标为待确认的材料不得升级成已确认项目规则。业务、权限、状态及验收仍须指向目标项目的 `source_refs`，不能以模型生成或多数票取代权威来源。

### 4.4 另外两项小而可验收的问题

- **中文长句命中不足。** TypeScript indexer 会把连续中文记成一个连续词 token，没有使用本仓库 Python 召回脚本已有的中文二元词元扩展。例如刚新增“导入订单前保留小数”后，搜索“导入订单”或 `Decimal` 可命中，搜索“请检查导入订单前保留小数的规则”未命中。一个样本不能代表覆盖率。应加固定结果测试，再评估最小中文词元策略，避免以模糊扩大召回噪音。
- **架构初始化提示指定项目类型。** `buildArchitectureInitializationModelPrompt` 将任何根目录说成“VS Code 插件项目”，并把 `npm run build` 作为最低 Node/TypeScript 验证。在只含 `go.mod` 或 `pyproject.toml` 的临时工作区里，实际生成的提示仍如此。用户确认 AI 写入 `ARCHITECTURE.md`，因此它已经是交互链中的具体要求。应识别可核实的项目类型，未知时明确记录为未知，并按实际技术栈查找验证入口。
- **安装状态与幂等性边缘。** [isWorkspaceHarnessInstalled](../src/workspaceScaffold.ts#L114-L122) 把存在任意 `.ch` 目录视为已经安装，空 `.ch` 也会命中。安装器对空工作区第一次写完整的模板 `AGENTS.md`，直接第二次调用会因新文件没有 append marker 再加一次整份模板。已有自定义 `AGENTS.md` 的单独路径和第三次调用已经带 marker 的路径都没有相同追加问题。现有测试没有覆盖“新装后立即重复调用”。这是宿主安装契约的回归测试缺口，不能据此批量覆盖目录。 |

## 5. 分阶段实施方案

### 阶段 A · 紧急文档隐私与空白模板

优先为内置技能索引程序和 TypeScript 运行时定下相同的 frontmatter 隐私契约。首选受控元数据字段 `private` 和 `memory_visibility`，不应只靠自由文本标签或 UI 开关。跳过整份 private 或 no-memory 文档，剥除内联私有块；按文档写清允许的 `status` 值处理 `archived` 和 `superseded`。无效或解析不明的私有标记不能静默放行。检查必须发生在索引内容和候选提示构造之前。

随后把未填写的项目热区与填写说明分开。推荐将使用说明、留存门槛、隐私说明和结构示例留在不参与 observation 构造的 `.ch/docs/memory/README.md` 与 runbook 索引。`PROJECT_CONTEXT.md`、`USER_PREFERENCES.md`、事件、风险、待办、经验文件只放元数据、标题、空白内容区域和用户真实条目。避免 HTML 注释方案暗中承担所有索引边界，因为那难以明确区分未来维护内容。

在插件运行时修改前，先确认工作区实例能否只读所有 memory 热区和补充 runbook，跨两个独立路径证明既有项目文字没有需要静默过滤的事实。测试使用临时仓库和合成私有标记，不读取真实 home 数据。更新索引时不得把私有正文写进 observation JSON、summary、debug 或调用日志。UI 的解释仍使用简体中文。

### 阶段 B · 自动写入与中文召回准入

1. 把“出现错误或特定关键词”与“确认根因并可复用”分开。词法可以找候选，不能由 `no/没有/未发生` 的关键词独立触发结论。自动候选缺少明确事实、措施和验证时不写入事件或坑点。保留自动化作为整理候选的帮助，业务规则要有权威来源或由人审核。
2. 补充已验证的对照样例，记录 `cue`、`lesson`、`evidence` 和来源，区分“观察到相关”“单次共变”和“证据支持的可迁移经验”。回放缺项时不生成候选。测试误报词、否定句、空响应、只报告错误码和可靠的已确认经验。
3. 为 CJK 召回增加通过实际短词、复合长句、分隔符、英文标识混写和同义表达对照的测试，选择有边界的分词或 n-gram 方法。比较召回 precision、recall、prompt 增长与候选多样性。无命中提示本身是正常状态，不能把所有段落强行塞入模型 prompt。
4. 每轮仅将确有价值的事件写入 `EVENT_MEMORY.md`。不把普通成功、常规构建和泛化措辞写成坑点，不用记忆替换规格或执行证据。

### 阶段 C · 初始化兼容与安装器性质测试

- 将架构初始化 prompt 改为读取真实目录、项目说明和清单后做最小正确表述，允许多语言、多包和无法确定的状态。由项目现有事实来源决定是否跑 Node build 或其它验证。不给每个未知仓库硬套本插件目录与命令。
- 把当前安装器当保留式补充操作，不先改成覆盖同步器。为首次安装两次、人工删除标记后的重复调用、自定义根规则、用户已编辑的架构说明、已有 skills、Ontology、memory、生成索引、active/completed 计划、CRLF 和 `.gitignore` 各自建立 fixture。
- 评估 `.ch` 目录本身是否足以当安装完成标记。若不够，另行设计可迁移的 manifest 或哨兵机制。任何新版本检测必须把当前合法但无标记的目录视为既有或未知，不能触发覆盖和全量重装。
- 删除或覆盖只属于用户明确选择的单独迁移。默认同步继续“只补新文件、保留已有内容、受管区块可识别、逐项映射”的原则。若准备更新已有模板段，先给出 before/after 和冲突报告，再由人决定合并。

### 阶段 D · 借用改进方法，暂不安装在线优化框架

把 Harness² 的研究循环压缩为仓库内离线评审步骤，不增加默认 runtime skill。对一条提案记录改动前基线、具体触发场景、同输入运行差异、未解决失败及回退证据。一般通用问题与目标项目专有问题分开。候选改动通过 `npm run build`、确定性单测、工作区 scaffold ontology 校验和保留式合并 fixture 后才进入 review。

涉及自然语言行为且静态测试不足时，先用确定性模拟 CLI 和合成小仓库比较旧规则、新规则和反例。需要模型帮助审阅时，每一组先使用一个轻量隔离场景、限定轮次和 token，记录延迟、调用开销与决策差异。仅对高影响、重复发生且有明确安全边界的用例追加第二场景。任何离线提案都不得自动改写真实仓库规则、产品规格、ontology、用户偏好、长期记忆或 Loop/Loop+ 验收状态。

维护文档和 memory 模板时，用现有规则与单测完成审阅即可。只有提案会在不同场景产生相反判断、收益依赖模型措辞、或需要比较多个策略时，才使用 Harness² 风格多候选试跑。只有重复样本显示稳定净收益，且没有损害原先保护项，才考虑推广。

### 阶段 E · 何时才值得全面评估

只有 P0/P1 通过且存在明确业务需求时，另行设计模型驱动的 harness 优化试验。先选可公开或经授权的代表任务，冻结运行环境、CLI 版本、网络、验证规则和 token 预算。记录基线、正向和负向样例、失败回退、资源成本和跨项目迁移。模型试验与正式用户任务分离，只输出 proposal 与报告，默认由用户批准。任何外部资料、模型调用费用和代码导入遵循当前独立的审批与许可要求。

## 6. 验收矩阵

| 范围 | 必须出现的检查 | 通过标准 |
| --- | --- | --- |
| 文档 privacy | `private: true`、`memory_visibility: private`、`no-memory`、有私有块的公有文档、缺字段与无效字段 | 私有正文既不入候选 index，也不进 prompt 和 summary。公有正文仍正常召回。无效隐私元数据不能被解释为公开。 |
| 记忆状态和说明 | `active`、`superseded`、`archived`；空白 starter；说明文档；一条真实合成经验 | 仅允许的活动事实按门槛召回。空项目没有样例、说明或 `TODO` 自动注入。真实经验的来源和内容不丢失。 |
| 自动候选 | 正面案例、否定案例、词中碰撞、空输入、可复用根因和措施 | 否定措辞不造坑点或事件。缺少证据不升级。证据完整案例可保留并指回安全、精确的来源。 |
| 中文查找 | 两字短语、较长 CJK 句子、词汇混写、相关但不同主题、无关内容 | 在固定 golden queries 上公布 precision/recall 和 prompt 字符差。相关项可找到，明显无关项不过度涌入。 |
| Architecture | TypeScript/VS Code fixture、Python fixture、Go fixture、缺少 manifest 的 fixture | 提示按已发现事实选择结构和验证入口，不能对非 Node 项目默认生成插件章节或 `npm run build`。不确定事项明确标示。 |
| 安装与保留 | 清空项目安装一次、立即重复、自定义根 AGENTS、存在 `.ch` 的旧项目、局部缺项 | 骨架规则最终只存在一次。现有用户文件逐字保留，缺项可补齐。`.ch` 不是可靠状态时 UI 不静默假装完成。所有修改都有逐路径证据。 |
| AI 试验边界 | dry run、故障或解析错误、超预算、选择和回退失败 | 不触碰生产或个人上下文，不自动更新事实来源，预算封顶且能停止，失败标为失败而不伪造成效。 |

## 7. 本轮建议新增与不新增

- **建议进入计划的内容**为 P0 隐私读路径审计、privacy fixture、模板说明分离和空项目召回测试。
- **建议等待 P0 基线的内容**为中文召回范围、事件和坑点识别门槛、Architecture 项目类型检测和安装状态契约。
- **保持既有设计的内容**为 `.agents/skills` 低噪音原则、三个随包技能、Ontology 的项目初始化、memory 热区分层、执行计划的独立状态和保留式合并。
- **本轮不做**为复制 Harness² 源码或 Python 运行栈进扩展，预装 Codex/OpenCode 多 harness component tree，引入付费调用、后台自动重写、全量历史迁移，或给每个仓库加新的核心技能。

P0 若仅做文档和 fixture 属于独立文档或维护工作，使用任务列表和验证记录，不新增 `exec-plans`。若决定连同 TypeScript runtime 过滤、设置界面或安装状态跨模块实现，先按 `.ch/docs/exec-plans/README.md` 创建独立 `feature` 或 `bugfix` 计划，分别写定语义、兼容边界、测试和产品清单影响，再执行。当前阶段依然保留所有项目规则、实现和用户数据，不因研究参考而批量迁移。

## 8. 验证、许可与回收

本次已经通过以下有限验证。它们不等于 proposal 中 runtime 改进已实现。

- `git status --short --branch` 确认官方源码为干净 checkout `main`，commit `6868817518876de8fd170c6a8354daca273b6191`。
- Harness² deterministic demo 首次执行 `--k 2 --mode parallel`、`--k 2 --mode sequential`、`--k 2 --mode both` 均为 2/2 success。同设置再次运行显示任务 skipped。`tests.test_workflow`、`tests.test_stage_retry`、`tests.test_requested_mode_resume`、`tests.test_task_input_identity` 合计 23 项通过。
- scaffold 根目录 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。`--status-report` 为 `needs-initialization`，与项目中性占位符合预期。ontology 的 9 项 Python 单测通过。
- 插件基线 `npm run build` 未运行，因为本轮只写调研文档。独立临时 outDir 编译当前工作区源码成功。随后在临时 `HOME` 运行 `workspaceScaffoldSkillPaths.test.js`、`workspaceHarnessInitialization.test.js` 和 `memory/*.test.js` 共 25 项，通过。
- 两个对照执行器中 Codex surface 识别 5 个合规文件，OpenCode surface 识别 0 个，体现当前模板遵循 Codex 语义。对照只读代码能力验证。
- 合成工作区检查了文档级隐私标记、条目状态、空模板、普通英文、中文短句和架构初始化提示。测试没有触碰用户 memory 和任务数据，也没有执行真实模型调用。

文档中的代码、数据和图表不在模板项目交付范围内。若未来另行决定复制源码，应保留 Apache 2.0 的 NOTICE 与许可文本，并逐项核验 `third_party/` 和外置 benchmark 数据许可证，不能只凭上游主目录 license 推定第三方内容可重发。

上游源码 clone 将留在用户指定的 `~/work/harness2` 供本地查看。本轮 recall 包、临时编译输出、demo、fixture 工作区及对照脚本均在 `~/work/tmp/20261222/harness-squared-review/` 中运行。完成后将删除该临时目录，不把它或其生成物加入仓库。

## 参考来源

- [Harness² 开源仓库 README](https://github.com/google-research/harness2) · 上游能力、支持范围、安装、组件和许可证。
- [Harness² main commit `6868817`](https://github.com/google-research/harness2/commit/6868817518876de8fd170c6a8354daca273b6191) · 本次核对的源码快照。
- [Harness² 论文 `arXiv:2610.14224v1`](https://arxiv.org/abs/2610.14224) · Propose–Probe–Compose、实验结果、消融、失败分析和研究局限。
- `~/work/harness2/harness2/core/` · 本地只读核对的递归、选择、经验库、上下文、任务调度、预算和结果恢复实现。
- [`media/workspace-scaffold`](../media/workspace-scaffold) · 目标通用模板及契约测试。
- [`workspaceScaffold.ts`](../src/workspaceScaffold.ts)、[`memoryPaths.ts`](../src/memory/memoryPaths.ts)、[`memoryFiles.ts`](../src/memory/memoryFiles.ts)、[`memoryIndexer.ts`](../src/memory/memoryIndexer.ts)、[`memoryRecall.ts`](../src/memory/memoryRecall.ts)、[`memoryConsolidator.ts`](../src/memory/memoryConsolidator.ts)、[`promptRuntime.ts`](../src/promptRuntime.ts)、[`modelSettings.ts`](../src/extensionHost/modelSettings.ts)、[`workspaceScaffoldSkillPaths.test.ts`](../src/test/shared/workspaceScaffoldSkillPaths.test.ts) · 本仓库本轮源码与测试。
- [Ontology 概念 `harness.workspace_scaffold`](../.ch/docs/ontology/domains/harness-governance.json)、[功能清单](../.ch/docs/product-specs/FEATURE_INVENTORY.md)、[记忆流转规则](../.ch/docs/MEMORY.md)、[CodeGraph 对齐](../.ch/docs/references/codegraph.md) · 当前事实来源及产品边界。

[upstream]: https://github.com/google-research/harness2
