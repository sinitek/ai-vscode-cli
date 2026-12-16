# 修复 Pi 新建对话无法继承思考力度

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Pi

## 背景与目标

Pi Vibe 的启动前选择原先只在当前 Tab 暂存，运行后切换思考力度只发送原生 RPC。此修复保存经原生会话确认的思考力度，使新对话按相同档案和精确 `provider/model` 恢复偏好。

## 范围与非目标

复用模型偏好存储，接入 Pi 档案预览及新会话首回合。保留已有原生会话、Loop 角色路由、原生档案默认、模型选择行为。无发布或用户数据迁移。

## 验收标准

- [x] 启动前的选择在 Pi 原生接口应用后写入模型偏好存储，运行中的选择在 Pi 原生 RPC 确认后写入。同档案同模型的新 Tab 可读取偏好，启动时经 Pi 原生接口应用。
- [x] 新 Tab 的档案预览按当前模型支持的档位筛选偏好，保留 `ultra` 的显示值并映射到 Pi 原生 `max`。

## 影响面与风险

- 模型偏好、Pi 会话 RPC、Webview 选择消息及对应产品规格/设计/本体。
- 只有原生调用成功且 Tab、会话和档案绑定仍有效时，才保存用户选择。

## 验证记录

- 原任务记录 Pi 定向单测及 ontology 校验通过。归档时在 `4ebff1e9` 的隔离源码运行 `npm run build`，通过。复跑 `piSessionOptions` 和 `clipagescriptruntimecoverage` 中与档案预览、原生选项确认、绑定校验和 `ultra` 映射相关的 5 项测试，全部通过。
- 本次验证未启动 VS Code Extension Development Host 或真实 Pi 会话。归档依据为当前持久化实现、原生选项应用链路和定向回归。
- [功能清单](../../../product-specs/FEATURE_INVENTORY.md)已记录按档案和模型恢复 Vibe 思考偏好的行为。
