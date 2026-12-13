# 简化八个 CLI 的思考能力配置

- 日期：2026-12-13
- 类型：feature
- 关联计划：无（不改动已有 Pi 对话思考偏好计划）
- 状态：completed
- 负责人：Pi

## 目标与范围

逐一核对八个 CLI 配置页和快捷添加；移除可视化中的思考启用开关、默认档位与支持档位声明。生成新模型时自动启用 CLI 原生支持的思考能力；保留源码高级配置及对话/Loop 档位选择，不伪造 CLI 或服务不支持的值。

## 验收与风险

- [x] 八个 CLI 的可视化和新建弹窗无需手填思考能力；显示摘要等非能力设置不受影响。
- [x] Pi、OpenCode 新模型默认开启；Kimi 仅补缺失的 ACP 能力/档位声明；ZCode 切换默认模型不串用源模型的原生选择。
- [x] 字段隐藏不清空无关原生数据，非法配置仍报错；构建、配置单测及 Chromium 验证通过。

## 任务列表

- [x] 定位八个 CLI 的表单、默认及运行边界。
- [x] 实现和回归。
- [x] 验证并更新功能清单与 ontology。

## 验证记录

- `npm run build`：通过。
- ontology 校验：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过（domains=2、concepts=18、relations=16、rules=197、workflows=3、documents=3）。
- 串行配置回归：Claude、Codex、Grok（含 CLI model、reasoning 与 host-wire）、DSH（含页面及自定义模型能力）、Kimi Code（含文档契约）、OpenCode、Pi、ZCode 共 17 个测试文件，211 tests 全部通过。
- Chromium：`scripts/config_webview_bridge_smoke.cjs` 通过，使用 `getConfigViewHtml` 生成的真实 Webview HTML 和真实静态资源；桌面 1280px 与原生弹窗 320px 两种视口均无浏览器错误。证据位于 `~/work/tmp/20261213/config-webview-bridge-smoke-final/`。
- Chromium runner 原有工具栏断言未覆盖配置目录中的 `配置 CLI 可见性` 按钮；已同步更新脚本断言，验证导入/导出按钮与 CLI 可见性按钮均存在。
- `git diff --check` 与 `node --check scripts/config_webview_bridge_smoke.cjs`：通过。
