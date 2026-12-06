# 统一配置 TOML 解析

- 日期：2026-12-06
- 类型：bugfix
- 状态：completed
- 关联计划：无；独立 Loop+ attempt，不承接其它任务指令。

## 目标与验收

删除 Grok/Kimi 编辑及 TOML 模型导入的自写语法解析和同输入双解析，复用已安装 @iarna/toml。保留 API、普通数据表示和写回风格；多行字符串、注释、嵌套表、旧夹具和空输入通过，禁止键、不可表示值和非法输入安全失败且不回显凭证行，编辑保留上一份有效文本。

## 范围、风险与缓解

修改 grokToml、modelimportshared、Grok/Kimi 源码格式检查及对应测试。语法只有依赖实现，适配层只做解码后键安全与普通数据规范化。@iarna/toml 2.2.5 在构表时可能访问继承属性，所以复用其已发布 parser 类的三个键回调，升级依赖必须跑安全回归。混合数组与依赖 0.5 语法冲突：明确拒绝，保留旧有效文本，不保留第二解析器；decision-model choice=narrow/confidence=0.98859。日期、大整数、非有限数不转为普通数据，嵌套数组仍拒绝序列化；源码格式检查只检查语法，不改写原文。修复空数组丢失、数组表嵌套路径及数字数组写回问题。无新依赖、不改变其它平台、不提交发布。

## 验证计划

执行 npm run build；运行受影响 Grok/Kimi 配置、配置服务和导入单测。合成输入与临时目录核对旧/新行为、正常入口解析次数、安全失败及读写往返。维护功能清单、本体规则与稳定边界说明，保留并发文档修改。无布局或交互实现变更，浏览器不适用。

## 当前进展

已完成实现、旧新对照和回归。最终 `npm run build` 通过；14 个配置/导入测试文件 236/236，通过，无失败/跳过；ontology validate 通过，ontology 工具单测 9/9；定向空白与 diff 检查通过。验证日志和旧新对照脚本保存在忽略目录 `.tmp/config-toml-*`。

实际运行 `node .tmp/config-toml-compare.cjs`，确认最小多行样例从未闭合错误修为 text=hello\n/next=1；空数组不再丢失，数组表 options 路径由错误的 [options] 修为 [agents.options]，大整数从舍入改为拒绝。`node .tmp/config-toml-counts.cjs` 测得导入供应商/发现 2→1，Grok/Kimi apply 6→3，Codex apply 2→1；每次调用只有依赖语法。计数脚本初次旧代码 VM 数据跨 realm 被新的普通对象判定拒绝，增加 JSON 桥接后成功；不是生产失败。

最终测试命令：`node --test dist/test/config/grokConfigMapping.test.js dist/test/config/grokConfigPage.test.js dist/test/config/grokReasoningConfig.test.js dist/test/config/grokSkills.test.js dist/test/config/kimiCodeConfig.test.js dist/test/config/kimiCodeConfigPage.test.js dist/test/config/kimiCodeDocContract.test.js dist/test/config/modelimport.test.js dist/test/config/modelimportplatformstrategies.test.js dist/test/config/modelimportui.test.js dist/test/config/configSourceValidation.test.js dist/test/config/configService.test.js dist/test/config/configuredModelRepository.test.js dist/test/cli/grokConfigModels.test.js`。

稳定事实见 `.ch/docs/design-docs/config-toml-parser.md`，功能清单与模型导入本体规则已同步，仅局部追加并保留并发文档改动。未覆盖 Windows/Linux 原生、真实服务/凭证、已安装扩展/图形宿主、全仓测试、完整 TOML 1.0；无 UI 实现变化，不启动 Chromium。后续只改文档和报告，不影响上述最终构建/测试证据；主任务仍需独立验收兼容策略与依赖内部类耦合。


## 2026-12-06 公开入口兼容纠正

本计划首轮关于混合数组一律拒绝、全部继承同名键拒绝的结论被独立公开入口回归证实不符合旧契约；上述段落仅保留为首轮历史证据，当前约束以 `.ch/docs/design-docs/config-toml-parser.md` 为准。后续配置兼容 attempt 已先补公开服务四项回归（旧三模块 4/4、修复前 0/4、修复后 4/4），恢复混合数组既存档案应用，仍拒绝保存及导入；恢复 toString 等自有字符串字段的完整读写/导入/应用，不放开危险表路径。新验证产物在 `.tmp/config-toml-compatibility/run-20261206-01/`，不覆盖首轮/独立回归证据。详细本轮命令、最终测试数及限制由 round-4-config-toml-compatibility 报告记录。
