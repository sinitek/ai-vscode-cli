# Pi 配置复用 Grok 交互

- 日期：2026-12-13
- 类型：feature
- 关联计划：[Pi CLI 接入](2026-12-12-feature-pi-cli-integration.md)
- 状态：completed
- 负责人：Codex

## 目标与验收

- Pi 配置分组的“添加”打开 Grok 使用的快捷弹窗，支持协议选择、解析或手填模型、创建后选中、“跳过”和取消。
- 两个 CLI 共用可视化的公共参数、模型列表与详情、增删对话框及模式切换。Pi 使用自己的原生 JSON，保留多供应商、默认引用、未展示字段、现有 Agent 配置与 MCP 设置。默认模型和 thinking 只在模型公共参数区提供一个编辑入口，settings 页显示摘要并保留其它 JSON 设置的源码入口。
- 添加模型到同一个 Pi provider 时复制所选模型的其它参数，覆盖 ID 并省略可选名称；新 provider 使用空模型模板。
- Pi 的模型 API 可选择当前 Pi 1.10.0 内置协议，也可填写扩展提供的自定义 API 名称；模型发现仅对宿主明确支持的协议启用。
- 从配置中心验证两个 CLI 的现有路径、桌面与窄屏，以及 Pi 原生输出。

## 影响面与验证

配置 Webview、模型解析策略和配置页测试。重点核对旧档案、同名跨供应商模型、未知字段、异步解析与非法源码恢复。先执行构建和定向测试，再执行页面回归与隔离宿主验证。

## 当前进展

- [completed] Pi 配置快捷添加接入共享的范例导入与模型解析弹窗。
- [completed] Pi 可视化字段、模式页签、模型列表/详情、添加与删除确认复用 Grok 的既有 UI 组件和样式。
- [completed] 配置构建、Pi/Grok 页面回归、窄屏 Chromium 交互与最终清单/ontology 校验。

## 验证与结论

- `npm run build` 通过。
- `npm run test:page` 通过，580/580。
- `node --test dist/test/config/piConfigPage.test.js dist/test/config/newConfigFromExample.test.js dist/test/config/modelimportplatformstrategies.test.js dist/test/config/modelimport.test.js` 通过，58/58。
- `node --check media/config/assets/config-app-ui.js` 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 与 `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过，Ontology 测试 9/9。
- `node /Users/fangjiawei/.codex/skills/impeccable/scripts/detect.mjs --json media/config/assets/config-app-ui.js media/config/assets/index-Dl7d6WMN.css` 返回无发现。
- Chromium 检查使用生成的实际配置 Webview HTML 和模拟配置宿主，成功从 Pi 配置卡片打开快捷添加，确认密钥遮蔽和首字段焦点；随后从 Pi 档案新增模型、验证模型弹窗自动聚焦和 Enter 提交、切换 JSON 源码/可视化并保存模型。桌面 1280px 和窄屏 320px 均通过；页面、编辑器和模型工作区无横向溢出。过程无浏览器控制台或页面错误。浏览器结果、操作截图位于 `/Users/fangjiawei/work/tmp/20261213/pi-config-review/`。这项检查未启动 VS Code Extension Development Host。
- Grok 原有单测 12 项与配置页整组 580 项均通过，模型配置方式及样式使用现有 Grok 组件与主题类，未改 Grok 的配置行为。
