# TypeScript 运行时记忆隐私过滤

- 日期：2026-12-22
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/active/2026-12-22-bugfix-harness-memory-scaffold-integrity.md`，本计划记录其中 TypeScript 运行时隐私的实施与验证。
- 状态：completed
- 负责人：Codex

## 背景与目标

运行时已剥离内联私有块，但在生成 observation 前丢弃了 front matter，导致整文档隐私和归档标记无法生效。在读取热区文件和踩坑汇总时统一判断可见性。

## 范围和验收

- 私有、归档和已替代文档从 observation、召回、记忆注入和生成文件中排除。
- 缺失字段的公开文档兼容旧行为。显式的未知状态、无效及冲突隐私声明保守排除。内联私有块继续过滤。
- 用隔离的工作区和运行数据验证正常索引与 prompt 入口，并核对已生成文件在重建时被覆盖。
- 中文分词、自动提炼器、模板和架构安装留在现有范围之外。

## 影响与验证

- 源文档读取、工作区索引、召回诊断及其产品和语义文档。
- 运行 `npm run build`、独立隐私回归、记忆域和 prompt 运行时相关用例。同步功能清单和 ontology。

## 验证结果

- 旧实现用最初 14 项合成用例复现整文档和 focus 隐私失败。运行时入口测试沿用项目的 VS Code API mock。
- `npm run build` 通过。独立 `memoryPrivacy.test.js` 24 项通过。完整记忆目录及 `promptRuntime`、`promptRuntimeCoreCoverage` 58 项通过，含上述 24 项。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，Ontology 单测 9 项通过。功能清单、记忆规则和运行时设计已同步。
- 使用 macOS / Node.js 24.22.2，访问源文档与生成物均使用隔离目录。未执行 Windows / Linux 本机、真实扩展宿主和模型验证。TypeScript 没有单独的 retrieval-debug 写入入口，生成文件检查覆盖工作区索引、observation、召回 Markdown 及 JSON 摘要。
- 旧派生文件由下次召回覆盖。非本次生成的历史提示、日志及实际用户数据不在本次处理范围。

## 内联隐私边界补验

原剥离正则会在同名内层标签闭合处提前结束，未闭合标签也会留下原文。共享读取入口改为按顺序扫描 Markdown 代码、注释和私有标签。匹配结束标签按嵌套顺序关闭区域，未闭合的区域保留隐藏状态至文件末尾。公开代码示例按字面保留，外层私有区域覆盖其中的代码和注释。

新增三项合成回归，旧实现全部失败，修复后全部通过。集成夹具核对热区和踩坑文档的 observation、召回包、生成产物与真实提示词拼接入口。`npm run build`、记忆及 prompt 相关用例、Ontology 校验和九项本体单测均通过。整文档判定沿用既有回归。自动记忆提炼的隐私入口共用同一函数，其既有单测纳入相关验证。
