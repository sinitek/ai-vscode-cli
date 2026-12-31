# Vibe 普通发送与 Grok 委派规则交付修复

- 日期：2026-12-30
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景

普通 Vibe 输入区多出手动委派按钮。Grok 子会话将规则读取请求作为最终答复返回，宿主误判为成功。

## 目标

从普通发送进入委派。确保没有文件工具的 Grok 获得本轮规则正文，且规则读取失败不会被标为完成。

## 范围

输入区、委派卡片联动、Grok 只读子会话、相关测试及桌面烟测入口。

## 非目标

不改用户配置、模型选择、普通 Grok 工具或授权边界。

## 验收标准

- [x] 输入区没有额外委派按钮或空行，管理和提案操作可用。
- [x] 索引模式下的 Grok 只读调用可返回业务回答，纯规则请求按失败处理。

## 影响面

Webview、宿主规则渲染、子任务结算、烟测和产品说明。

## 风险与缓解

普通发送不授予额外权限。避免规则失效时重复外发，区分对错误的引用和实际错误。

## 验证计划

执行 npm run build、相关 node --test、生成 Webview 的 Chromium 检查和 Grok 原生隔离验证。

## 测试与清单同步

- 迁移手动表单相关用例和桌面烟测脚本。普通输入区不再主动查询目标选项。写提案按原调用标识核验用户确认的目录，普通只读请求无需点击。
- 初次编译发现一处旧测试引用的消息对象未返回，修正后 `npm run build` 通过。
- 使用临时 Playwright 1.61.1、本机 Chromium 1208 和原生 Grok 执行下列定向测试。726 项通过，无失败或跳过。包含真实生成的 Webview、宿主提示构造、规则失败保留子 Tab、普通发送及卡片操作。独立检查两个宽度的页面截图，无按钮残留和横向溢出。
- 功能清单、运行时设计、CLI 参考和避坑手册已同步。执行 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，本体测试 9 项通过。

```sh
node --test --test-timeout=90000 --test-concurrency=2 dist/test/webview/vibeDelegation*.test.js dist/test/vibeDelegationRuntime.test.js dist/test/extensionHost/{vibeDelegationGrok,promptInteractiveRuntime,promptRuleIndex}.test.js dist/test/core/promptRuleLibrary.test.js dist/test/extensionHost/{vibeDelegationHost,vibeDelegationChild,vibeDelegationCapabilities,vibeDelegationNativeOptions,vibeDelegationPermissions,vibeDelegationWriteScope,interactiveTurnGrok}.test.js dist/test/vibeDelegationProtocol.test.js dist/test/webview/{cliPageStaticRenderCoverage,clipagescriptruntimecoverage}.test.js scripts/vibe_cli_delegation_smoke*.test.cjs
```


## 任务列表

- [x] 核对入口和真实子消息
- [x] 移除多余入口并适配回归
- [x] 修复无工具规则交付与失败回传
- [x] 验证与收尾

## 决策记录

保留普通发送的用户意图识别和父消息卡片的权限确认。所有 Vibe 子会话都没有普通父轮的规则补发流程，因此构造初始和重试提示时统一使用已有的内联规则方式。隔离 Grok 不接收原生任务工具指令。仅有规则补发请求的回复按失败结算，正常正文中提到该错误仍按原结果处理。

## 当前结论

已移除手动委派入口。用原构造方式复现子消息中的规则编号，新提示词直接附上所选正文。使用 `buildThinkingPrompt` 和 `runGrokVibeReadOnly`、本机真实 Grok 与配置的回环服务验证固定天气样本。首次返回 Model response unavailable，具体原因未确定。独立复测使用原模型，发送前核验及启动各一次，回复包含 12℃、6℃和穿衣建议。宿主绑定和档案状态用测试替身。未实跑完整 VS Code 桌面双模型会话，未查询实时天气，未覆盖 Windows 和 Linux。
