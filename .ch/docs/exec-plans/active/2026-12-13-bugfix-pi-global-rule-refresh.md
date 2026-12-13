# 修复 Pi 全局规则更新在原生 Agent 会话中不生效

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：`../completed/2026-12/2026-12-13-feature-pi-global-rules.md`（验证原 feature 的同会话生效链路）
- 状态：in-progress
- 负责人：Codex

## 目标与边界

未配置原生覆盖时保留 Pi 源 Agent 目录，规则改动也让同一会话下一回合重新加载。已有原生覆盖仍使用隔离修订。宿主按当前有效档案定位读取与保存文件，遵循 Pi 的 `AGENTS.override.md` 优先级。已运行的回合和项目规则不变，不访问用户运行数据。

## 验收与验证

- [x] 无档案、目录型档案、原生覆盖档案按有效全局上下文刷新下一回合 runner；无变化正常复用。
- [x] 规则面板展示及宿主定位一致，档案解析失败时不回退写入默认目录。
- [x] 构建、规则/Agent/runner 回归和 ontology 校验通过。
- [ ] 隔离原生 Pi / Extension Development Host 同会话端到端验证尚未执行；当前由指纹与生命周期单测覆盖，记录为验证边界。

## 决策与风险

Pi 上下文优先级首个存在的规则文件为 `AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD`；规则面板按此路径展示、读取与保存。仅将有效规则内容指纹纳入 Pi runner 复用判定，不把非规则 runtime config 指纹纳入，以避免扩大重启条件。改动后同一会话下一回合等待旧 runner 释放后重启，运行中回合不热更新。原生覆盖档案仍将上下文快照到修订目录。

## 本轮验证

- `npm run build`：通过。
- `node --test dist/test/config/piConfig.test.js dist/test/interactive/runnerLifecycleStrategies.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/extensionHost/interactiveLaunchStrategy.test.js dist/test/webview/grokRulesFiles.test.js`：37/37 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `npm run validate:whitespace`：通过。
- 未在隔离 Extension Development Host / 原生 Pi 进程中手工验证下一回合规则内容；当前未完成此端到端验证，不作实证声明。
