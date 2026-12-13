# 修复 Pi 上下文用量显示

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed

## 背景与范围

Pi 1.10.0 的原生 `get_session_stats.contextUsage` 已接入，但空会话零值可以被渲染为 `0k`，缺失数值渲染为占位符；运行中在模型响应完成后不刷新，直到整轮收口。本次只修复 Pi 当前 Tab 的用量读取与显示，不改变其他 CLI 的占位、压缩策略或会话存储。

## 验收、风险与验证计划

- 有效正数显示（小用量不舍入为 `0k`），零值、缺失、无效或压缩后未知时隐藏标签与辅助文字。
- 采用原生快照，不使用会话累计值；回合起止、完成的 assistant 响应及成功压缩后刷新，丢弃迟到的旧读取。
- 标准 `npm run build`，再执行 Pi runner、宿主回合/压缩和 Webview 定向回归；隔离本机 Pi RPC 验证，无需用户会话或付费接口。
- 回滚限于本次 Pi 用量适配和 UI 修改，不修改配置或数据。
- 实现完成后同步功能清单、协议参考和业务本体。

- 标准 `npm run build`；Pi runner、宿主回合/压缩和 Webview 定向回归；隔离本机 Pi RPC 验证，无需用户会话或付费接口。
- 回滚限于本次 Pi 用量适配和 UI 修改，不修改配置或数据。
- 实现完成后同步功能清单、协议参考和业务本体。

## 当前进展

已核对本机 Pi 1.10.0 RPC 文档与实现：`get_session_stats.contextUsage` 是当前上下文窗口快照；没有统计时字段缺失，零值不作为可信用量。已实现原生正数校验、响应/压缩后的及时刷新、迟到读取隔离，以及 Pi 未知值隐藏和小用量精确显示。同步了功能清单、协议参考和 ontology。

验证：隔离副本 `npm run build` 通过；Pi runner、宿主回合/压缩和 Webview 相关测试通过，其中 Webview 大套件 323/324 通过，唯一失败是已有的 Pi 模型配置入口断言（与本次上下文标签测试无关，见 `Pi enables native model and thinking choices...`）。目标用量测试通过。工作区直接 `npm run build` 仍受并行 Pi thinking 改动在 `src/extension.ts:2037,2060` 的 TypeScript 错误阻塞（`ultra` 原生档位类型及 `string | null` 参数不匹配）；隔离构建暂时用 HEAD 版该文件排除此无关错误。
