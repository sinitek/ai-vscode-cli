# Pi 与 Codex 思考力度选项统一

- 日期：2026-12-13
- 类型：bugfix
- 状态：in-progress
- 负责人：Codex

## 目标与验收

Pi 对话选择器复用 Codex 的 low、medium、high、xhigh、max、ultra 六档与顺序。原生 off/minimal 不出现在下拉选项中。Pi 原生不支持的档位禁用，ultra 对应原生 max，成功回执保留用户选择的 ultra。Loop 角色的 ultra 同样正确传入原生 max。档案原生文档继续兼容旧值。

## 影响面与风险

修改 Webview 选项渲染、选择事件与回执，以及 Loop 执行参数映射。风险为界面显示与原生实际值不同，使用原生能力校验、回执确认与绑定隔离验证。回滚可撤回本次局部修改。

## 验证计划

构建、Webview 运行时测试、Pi 会话与 Loop 思考力度定向回归，以及 Chromium 下拉交互。同步功能清单与 ontology。原生 CLI 使用隔离目录检查 ultra 对应 max 的 RPC 设置，不发模型请求。

## 当前进展

已核对 Codex 共用六档渲染函数、Pi 原生七档能力与会话绑定。正在修改并补充回归。
