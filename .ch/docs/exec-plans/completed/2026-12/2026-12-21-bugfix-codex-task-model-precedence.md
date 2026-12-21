# Codex 任务标签优先使用实际执行配置

- 日期：2026-12-21
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

工作区恢复时面板直接读取共享模型存储，显式切换任务标签时旧逻辑还会把 Codex 历史选择写回该存储。已执行任务应从自身记录恢复模型和思考力度，缺失时沿用现有默认值。

## 范围与验收

- [x] 首次打开工作区和切回已有任务时，按标签执行记录恢复 Codex 模型及思考力度。
- [x] 修改当前任务选择、打开无执行记录标签及切换工作区时，分别验证待执行选择、原有默认值与快照隔离。
- [x] 沿用当前档案和 Loop 主子任务路由的所有权。
- [x] 通过构建、会话及面板定向回归，更新功能清单、运行参考和 ontology。

## 验证计划

`npm run build` 后执行编译后的会话和 Webview 定向单测，检查工作区 / Tab / 角色 / profile 边界。

## 决策记录

- 2026-12-21：decision-model 对两种候选优先级分类，选择任务执行选择与实际快照优先于共享默认；已完成的历史执行快照用于重新激活标签，缺少快照时回退现有选择。显式手动改选作为当前标签待执行草稿，不改写历史执行快照。

## 当前结论

代码和产品语义文档已同步。最终基于工作区当前分支代码通过 `npm run build`、`node --test dist/test/session/conversationTabConfiguration.test.js dist/test/session/sessionMessageActions.test.js dist/test/session/sessionMessageHandlersCoreCoverage.test.js dist/test/session/sessionTabCliSwitch.test.js dist/test/webview/clipagescriptruntimecoverage.test.js dist/test/webview/codexdualmodelwebview.test.js dist/test/extensionHost/modelSettingsStateOwnership.test.js`（434/434）、ontology `--validate`、JSON parse 和 `npm run validate:whitespace`。初次测试运行中 5 条旧断言依赖 Codex 标签恢复会回写共享偏好，按新的读取优先级更新后复跑通过。
