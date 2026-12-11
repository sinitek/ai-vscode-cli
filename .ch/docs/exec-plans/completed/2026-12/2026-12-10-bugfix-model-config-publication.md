# 配置档案与模型状态同步

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

旧心跳可能在显式应用后回推旧档案。Grok、Kimi Code、ZCode 的运行读回能以变化后的活动 ID 写入展示缓存。将当前窗口的发布和模型缓存提交集中到同一个刷新入口。

## 范围与验收

- [x] 主动刷新和心跳共用发布入口，过期请求、工作区或修订变化不能提交。
- [x] 以捕获的档案状态读取各 CLI 数据，执行准备继续读新鲜配置。历史恢复和配置编辑仍按明确档案使用模型数据。
- [x] 覆盖旧心跳晚到、同档案新修订和运行读回跨档，保留显式空档案、角色、思考档和 CLI 专用解析。

影响面是扩展宿主、配置模型仓储、定向测试、运行时设计、功能清单和 ontology。配置中心命令表、Skills 安装、CLI 协议和跨窗口写入约定不在本次变更范围。

## 风险与验证

以确定性 Promise 夹具验证交错顺序。按 `.ch/docs/TESTING.md` 执行 `npm run build`、仓储、配置切换、模型策略、OpenCode、DSH、角色和面板消息定向回归。用独立 HOME 的 Extension Development Host 核对应用与回显。

## 实施结果

- 主动刷新和心跳以窗口内请求序号、工作区、当前 CLI、各 CLI 共享修订号及本地写入代次校验读取，交由同一个入口同步提交模型数据、心跳基线和面板状态。聊天档案应用成功消息在状态刷新后发出。心跳也感知非当前 CLI 的同档案更新。
- Grok、Kimi Code、ZCode 和 DSH 的执行读回仅用于当前运行。仓储按捕获的 CLI 档案准备模型数据，保留原生空档案、平台解析和错误降级。历史恢复继续按明确 ID 验证保存的档案，Kimi 模型编辑由原保存入口写入指定档案缓存。
- 已同步运行时设计、功能清单和 ontology。工作树包含并行子任务已有变更，本计划范围限于配置模型发布。

## 验证结果

- `npm run build` 通过。中间构建报告返回值和测试夹具类型错误，修正后以最终源码重建。
- `node --test dist/test/config/{configuredModelRepository,currentConfigOwnership,configApplyQueue,configService,cliPageConfigCoverage}.test.js dist/test/extensionHost/{cliModelSelectionStrategies,opencodethinkingintegration,opencodethinkingrefreshstate,dshModelSelection,loopModelRouting,grokConfigModels,promptSessionHealth,workspaceHarnessInitialization}.test.js dist/test/session/{sessionMessageHandlersCoreCoverage,kimiModelMessageHandlers,conversationTabConfiguration}.test.js dist/test/webview/clipagescriptruntimecoverage.test.js` 通过，515 项，无失败或跳过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。 `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过，9 项。 `git diff --check` 通过。
- macOS 15.6.1 arm64，VS Code 1.149.0 隔离 Extension Development Host。执行 `SINITEK_PRODUCT_PATH="$PWD" node ~/work/tmp/20261210/model-config-publication/extension-host/runner.cjs`，活动构建路径对应当前仓库。实际操作 Grok 档案下拉从 A 切到 B，随后同 ID 保存触发心跳，Webview 显示编辑后模型，宿主普通、主和子模型一致，默认角色思考档保持空值。进程退出 0 且自有组自然退出，无页面错误。夹具和精简证据位于日期目录；未运行真实模型、双窗口同时写入、Windows 或 Linux 原生工作台。

跨窗口继续按现有最后写入生效。提交前连续两次观察到冲突时保留最近的已发布快照，后续心跳会再读。
