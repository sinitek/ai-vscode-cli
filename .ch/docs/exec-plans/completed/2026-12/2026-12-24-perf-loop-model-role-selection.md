# 减少 Loop 模型选择中的重复遍历

- 日期：2026-12-24
- 类型：perf
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

模型选项、主子角色、角色选中项和思考力度分批接入后，`buildModelState` 在生成选项和确定选中项时重复筛选同一批模型。每次筛选又为每个模型枚举全部角色键。应在单次调用中复用候选和角色匹配结果，保留现有配置与选择行为。

## 范围与影响面

变更限于 `src/modelSelectionStore.ts` 的角色查询与面板状态组装，以及 `src/test/core/modelSelectionStoreNormalization.test.ts` 的回归用例。覆盖按配置存储角色的 Codex、Grok 和 Kimi Code。保留对外 API、OpenCode 专用策略、宿主覆盖、存储格式及 Webview 展示。无新增依赖或跨调用缓存。

## 验收标准与风险

- 对单一配置的批量查询，角色表枚举次数不随候选数增长。按模型数和角色记录数之和线性处理，面板选项与选中项复用筛选结果。
- 保留原始角色键按大小写无关的首个匹配、选项顺序、原有大小写、缺省标记与无可选模型时的空结果。角色指定模型优先，其次是普通选择，再取首个可用模型。
- 用不同配置、大小写碰撞、含空格的键和连续更新防止误改语义。遇到差异先缩小至原有查询规则。必要时只撤回本次局部改动。

## 进展及验证

2026-12-24 已复现。用 Node 在内存中转译当前 TypeScript，并用现有 VS Code mock 加载模块。为单个 Codex 配置构造等量模型和角色键，用 Proxy 的 ownKeys 统计枚举。16、64、256 个模型时，单角色候选查询分别枚举 16、64、256 次，面板构建分别为 66、258、1026 次。计数衡量重复工作，不代表端到端延迟。

2026-12-24 已核对实现和新增测试。批量筛选在本次调用内按原始键的首次匹配建立索引，面板在一次遍历中为主子角色分配候选，与独立查询共用选中规则。用例覆盖大小写冲突、键中的空格、角色回退、配置切换和枚举上限。源码差异检查通过。

## 整体回归结果

2026-12-24 在 macOS arm64、Node 24.22.2 上依次运行以下命令，均退出 0。

```sh
npm run build
node --test dist/test/core/modelSelectionStoreNormalization.test.js
node --test dist/test/cli/grokmodelselection.test.js dist/test/extensionHost/cliModelSelectionStrategies.test.js dist/test/extensionHost/kimiCodeModelSelection.test.js dist/test/webview/codexdualmodelwebview.test.js dist/test/webview/grokmodelselection.test.js
git diff --check -- src/modelSelectionStore.ts src/test/core/modelSelectionStoreNormalization.test.ts
python3 .agents/skills/ontology/scripts/search_ontology.py --validate
```

核心 16 项和相关回归 52 项均通过，无失败、取消或跳过。两条新增测试分别验证角色键与选择规则、枚举次数上限。宿主及 Webview 用例覆盖配置切换、角色回退、选项回放、思考力度和角色消息。

通过 Node 加载本次构建产物，只为 Codex 激活一个配置，分别统计单角色查询和状态组装对角色表的枚举次数。

| 候选数 | 单角色查询改前 → 改后 | 状态组装改前 → 改后 | 主、子候选数 |
| ---: | ---: | ---: | ---: |
| 16 | 16 → 1 | 66 → 3 | 8、8 |
| 64 | 64 → 1 | 258 → 3 | 32、32 |
| 256 | 256 → 1 | 1026 → 3 | 128、128 |

复测从 `Model-0` 开始编号。奇数分给主角色，偶数分给子角色。各组完整候选顺序与选中值 `Model-1`、`Model-0` 均通过断言。单次查询的索引空间随该配置的角色键数量增长，调用之间不保留索引。

## 结论与边界

本次仅优化存储层内部计算，用户可见行为、持久化格式、接口和本体引用路径均未变，故无需更新功能清单或本体。验证覆盖定向单测与合成数据，未运行全仓测试、真实模型或图形宿主。Webview 仅验证 Node 用例，未测真实界面布局、键盘焦点与窄屏。
